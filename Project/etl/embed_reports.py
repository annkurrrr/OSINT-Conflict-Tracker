"""Phase 3 ETL step: give every OSINT report headline a 384-number embedding.

Model: all-MiniLM-L6-v2 (sentence-transformers), the ONNX export published as
Xenova/all-MiniLM-L6-v2, 8-bit quantized (onnx/model_quantized.onnx).
The browser embeds search text with the SAME files (app/public/models/...)
through transformers.js, so query vectors and stored vectors are comparable.

Pipeline per text (identical to transformers.js `feature-extraction` with
pooling 'mean' and normalize true):
  tokenize (tokenizer.json) -> ONNX model -> mean of token vectors over the
  attention mask -> divide by the L2 norm.

Each headline is embedded ON ITS OWN, exactly like the browser embeds one
query. The quantized model scales its activations over the whole input, so a
headline embedded inside a batch comes out slightly different (measured: mean
cosine 0.987, worst 0.967 versus the same headline alone). One at a time keeps
every stored vector identical to what the browser would compute.

Steps:
  1. Reads the distinct headlines that still need a vector (or all, --all).
  2. Embeds them (no database transaction is open during this step).
  3. In ONE transaction: copies (title, vector) into a temporary table
     (binary COPY, 16-bit floats: the column is halfvec(384), see 011_world.sql),
     updates the headlines table (one row per headline, see
     010_articles_bcnf.sql) in a single UPDATE, rebuilds the
     HNSW index (faster than updating it row by row) and writes an etl_jobs
     row. A "Regenerate embeddings" request queued from the admin console
     (status 'queued' in etl_jobs) is marked done in the same transaction.
     On any error nothing changes and a 'failed' etl_jobs row is written.

Usage (from the repo root):
  export DATABASE_URL='postgresql://postgres:<password>@db.<ref>.supabase.co:5432/postgres'
  etl/.venv/bin/python etl/embed_reports.py --model-dir app/public/models/Xenova/all-MiniLM-L6-v2 [--all] [--dry-run]
"""

import argparse
import io
import os
import struct
import sys
import time
from contextlib import closing
from datetime import datetime, timezone

import numpy as np
import onnxruntime as ort
import psycopg2
from tokenizers import Tokenizer

MODEL_NAME = 'all-MiniLM-L6-v2 (Xenova ONNX, q8)'
DIMENSIONS = 384
MAX_TOKENS = 512  # tokenizer_config.json model_max_length; transformers.js truncates here too


def parse_args():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--model-dir', required=True, help='folder with tokenizer.json and onnx/model_quantized.onnx')
    p.add_argument('--all', action='store_true', help='re-embed every report, not only the missing ones')
    p.add_argument('--dry-run', action='store_true', help='do everything, then roll back')
    return p.parse_args()


class Embedder:
    def __init__(self, model_dir):
        self.tokenizer = Tokenizer.from_file(os.path.join(model_dir, 'tokenizer.json'))
        self.tokenizer.enable_truncation(max_length=MAX_TOKENS)
        self.tokenizer.enable_padding(pad_id=0, pad_token='[PAD]')
        self.session = ort.InferenceSession(os.path.join(model_dir, 'onnx', 'model_quantized.onnx'),
                                            providers=['CPUExecutionProvider'])
        self.input_names = {i.name for i in self.session.get_inputs()}

    def embed(self, texts):
        enc = self.tokenizer.encode_batch(texts)
        ids = np.array([e.ids for e in enc], dtype=np.int64)
        mask = np.array([e.attention_mask for e in enc], dtype=np.int64)
        feeds = {'input_ids': ids, 'attention_mask': mask}
        if 'token_type_ids' in self.input_names:
            feeds['token_type_ids'] = np.zeros_like(ids)
        hidden = self.session.run(None, feeds)[0]                     # [batch, tokens, 384]
        m = mask[:, :, None].astype(np.float32)
        pooled = (hidden * m).sum(axis=1) / np.clip(m.sum(axis=1), 1e-9, None)
        norms = np.linalg.norm(pooled, axis=1, keepdims=True)
        out = pooled / np.clip(norms, 1e-12, None)
        assert out.shape[1] == DIMENSIONS, out.shape
        return out


def copy_binary(rows):
    """[(title, float32 vector)] -> a PostgreSQL binary COPY stream for (text, halfvec).

    halfvec's binary form is int16 dimensions, int16 unused (0), then one
    big-endian IEEE half float per dimension. Each vector takes 772 bytes
    instead of ~3.8 KB as text, which matters for ~90,000 headlines.
    """
    buf = io.BytesIO()
    buf.write(b'PGCOPY\n\xff\r\n\x00' + struct.pack('!ii', 0, 0))
    for title, vec in rows:
        t = title.encode('utf-8')
        payload = struct.pack('!hh', len(vec), 0) + np.asarray(vec, dtype='>f2').tobytes()
        buf.write(struct.pack('!hi', 2, len(t)) + t + struct.pack('!i', len(payload)) + payload)
    buf.write(struct.pack('!h', -1))
    buf.seek(0)
    return buf


def main():
    args = parse_args()
    dsn = os.environ.get('DATABASE_URL')
    if not dsn:
        sys.exit('Set DATABASE_URL (Supabase -> Connect -> Direct connection).')

    started = datetime.now(timezone.utc)
    try:
        run(args, dsn, started)
    except Exception as exc:
        record_failure(dsn, started, exc)
        raise


def record_failure(dsn, started, exc):
    """Log a 'failed' etl_jobs row on a fresh connection (the old one may be gone)."""
    try:
        with closing(psycopg2.connect(dsn)) as conn, conn, conn.cursor() as cur:
            cur.execute(
                'insert into etl_jobs (source, started_at, finished_at, status, notes) '
                'values (%s, %s, now(), %s, %s)',
                ('Embeddings: ' + MODEL_NAME, started, 'failed', str(exc)[:1000]))
    except Exception as log_exc:  # never hide the original error
        print(f'(could not record the failure in etl_jobs: {log_exc})', file=sys.stderr)


def run(args, dsn, started):
    embedder = Embedder(args.model_dir)

    # 1. Which headlines need a vector (short read-only query, then disconnect:
    #    an idle connection can be dropped while step 2 runs).
    with closing(psycopg2.connect(dsn)) as conn, conn, conn.cursor() as cur:
        where = '' if args.all else 'where embedding is null'
        cur.execute(f'select title from headlines {where} order by title')
        titles = [r[0] for r in cur.fetchall()]
    print(f'{len(titles):,} distinct headlines to embed')

    # 2. Embed each headline on its own (see the module docstring).
    t0 = time.time()
    rows = []
    for done, title in enumerate(titles, start=1):
        rows.append((title, embedder.embed([title])[0]))
        if done % 5000 == 0 or done == len(titles):
            print(f'  embedded {done:,}/{len(titles):,} ({time.time() - t0:.0f} s)', flush=True)

    # 3. Write everything in ONE transaction on a fresh connection.
    #    Leaving the "with conn" block commits; an exception rolls back.
    with closing(psycopg2.connect(dsn)) as conn:
        with conn, conn.cursor() as cur:
            cur.execute('set search_path = public, extensions')
            cur.execute("set local statement_timeout = '30min'")
            cur.execute('create temp table emb (title text primary key, embedding halfvec(384)) on commit drop')
            cur.copy_expert('copy emb (title, embedding) from stdin with (format binary)', copy_binary(rows))

            # Rebuilding the index once is much faster than maintaining it for every updated row.
            cur.execute('drop index if exists headlines_embedding_hnsw')
            cur.execute('update headlines h set embedding = e.embedding from emb e where h.title = e.title')
            updated = cur.rowcount
            print(f'{updated:,} headlines updated')
            # A parallel build allocates its graph in shared memory, which the small
            # Supabase instances cannot provide ("could not resize shared memory
            # segment"), so build in one process with ordinary memory.
            cur.execute('set local max_parallel_maintenance_workers = 0')
            cur.execute("set local maintenance_work_mem = '96MB'")
            t1 = time.time()
            cur.execute('create index headlines_embedding_hnsw on headlines '
                        'using hnsw (embedding halfvec_cosine_ops)')
            cur.execute('analyze headlines')
            print(f'HNSW index built in {time.time() - t1:.0f} s')

            cur.execute('select count(*) filter (where embedding is null), count(*) from headlines')
            missing, total = cur.fetchone()
            cur.execute(
                'insert into etl_jobs (source, file_name, started_at, finished_at, rows_read, rows_loaded, '
                'rows_rejected, status, notes) values (%s, %s, %s, now(), %s, %s, %s, %s, %s)',
                ('Embeddings: ' + MODEL_NAME, os.path.basename(os.path.normpath(args.model_dir)), started,
                 len(titles), updated, missing, 'done',
                 f'{len(titles)} headlines embedded one at a time; '
                 f'{total - missing}/{total} headlines now have an embedding; HNSW index rebuilt'))
            # This run also answers any "Regenerate embeddings" request queued
            # from the admin console (W6).
            cur.execute("select currval(pg_get_serial_sequence('etl_jobs', 'job_id'))")
            job_id = cur.fetchone()[0]
            cur.execute(
                "update etl_jobs set status = 'done', finished_at = now(), "
                "notes = coalesce(notes || ' ', '') || %s "
                "where source like 'Embeddings%%' and status = 'queued'",
                (f'Done by job {job_id}.',))
            if cur.rowcount:
                print(f'{cur.rowcount} queued admin request(s) marked done')

            if args.dry_run:
                conn.rollback()
                print('dry run: rolled back, nothing changed')
                return
    print('committed')
    # Clear the old row versions and refresh statistics (cannot run in a transaction).
    with closing(psycopg2.connect(dsn)) as conn:
        conn.autocommit = True
        with conn.cursor() as cur:
            cur.execute("set statement_timeout = '30min'")
            cur.execute('vacuum (analyze) public.headlines')
    print('vacuumed headlines')


if __name__ == '__main__':
    main()
