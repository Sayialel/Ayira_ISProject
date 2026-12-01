"""
Keeps every worker and gig embedded, continuously, from this machine.

The deployed engine cannot embed (the model does not fit in its 512 MB
instance alongside serving), and the GitHub workflow that should do it needs
repository secrets that are not set. Until then a brand-new account has no
vector, and its first AI match says "Your profile is still being prepared"
and ranks on keywords alone.

Run this on a laptop with the repository and .env during a demonstration or
any time new people are signing up. Every few seconds it embeds:

  - workers whose profile text has no vector or a stale one (new sign-ups,
    CV imports, edited bios and skills), and
  - open gigs whose text has changed (newly posted gigs).

A new account is matchable on the full semantic signal within about one
interval of saving its profile. The model is loaded once and kept, so each
pass after the first takes well under a second when there is work.

    .venv/Scripts/python -m eval.watch_embeddings            # every 15 s
    .venv/Scripts/python -m eval.watch_embeddings --every 5

Stop with Ctrl+C. Network errors are reported and retried on the next pass,
so a dropped connection does not end it.
"""

import argparse
import sys
import time
from datetime import datetime

from supabase import create_client

from app.config import settings
from app.services.embedding_store import (
    embed_texts,
    refresh_gig_embeddings,
    text_hash,
    to_pgvector,
)
from app.services.scoring import gig_text, profile_text


def _stamp() -> str:
    return datetime.now().strftime("%H:%M:%S")


def _pass(sb) -> tuple[int, int]:
    """One sweep. Returns (workers embedded, gigs embedded)."""
    gigs = sb.rpc("gigs_needing_embedding", {"p_limit": 1000}).execute().data or []
    stale_gigs = [g for g in gigs if g.get("embedding_hash") != text_hash(gig_text(g))]
    gig_count = refresh_gig_embeddings(sb, stale_gigs, gig_text) if stale_gigs else 0

    rows = (
        sb.table("users")
        .select("id, email, skills, bio, embedding_hash")
        .eq("role", "worker")
        .execute()
    ).data or []

    stale = []
    for row in rows:
        text = profile_text(row)
        if text.strip() and row.get("embedding_hash") != text_hash(text):
            stale.append((row, text))

    if not stale:
        return 0, gig_count

    vectors = embed_texts([text for _, text in stale])
    for (row, text), vector in zip(stale, vectors):
        sb.table("users").update(
            {"embedding": to_pgvector(vector), "embedding_hash": text_hash(text)}
        ).eq("id", row["id"]).execute()
        print(f"[{_stamp()}] embedded worker {row.get('email')}", flush=True)

    return len(stale), gig_count


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--every", type=float, default=15.0, help="seconds between passes")
    args = parser.parse_args()

    if not settings.supabase_url or not settings.supabase_service_role_key:
        sys.exit("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.")

    sb = create_client(settings.supabase_url, settings.supabase_service_role_key)
    print(f"[{_stamp()}] watching for profiles and gigs to embed, every {args.every:g}s "
          "(Ctrl+C to stop)", flush=True)

    while True:
        try:
            workers, gigs = _pass(sb)
            if gigs:
                print(f"[{_stamp()}] embedded {gigs} gig(s)", flush=True)
        except KeyboardInterrupt:
            raise
        except Exception as exc:  # network blips, Supabase hiccups: try again
            print(f"[{_stamp()}] pass failed, retrying: {type(exc).__name__}: {exc}", flush=True)
            # A long-lived client can hold a dead connection after a drop.
            sb = create_client(settings.supabase_url, settings.supabase_service_role_key)
        time.sleep(args.every)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nstopped")
