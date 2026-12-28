import asyncio
import json
import logging
from typing import Optional

from .cache import load_testcases_cached
from .config import settings
from .db import claim_next_pending_submission, execute, fetch_one
from .sandbox import judge_submission_sync

logger = logging.getLogger("liteoj.worker")

# Event-driven wake-up: 0 SQL queries when idle so Neon scales to zero after 5 minutes
judge_wakeup_event: Optional[asyncio.Event] = None
judge_semaphore: Optional[asyncio.Semaphore] = None
_worker_task: Optional[asyncio.Task] = None


def notify_new_submission() -> None:
    if judge_wakeup_event is not None:
        judge_wakeup_event.set()


def recover_stale_submissions() -> int:
    """Reset any orphaned JUDGING jobs from a prior Render container spin-down back to PENDING."""
    return execute(
        "UPDATE submissions SET status = 'PENDING', updated_at = NOW() WHERE status = 'JUDGING'"
    )


def _refresh_stats(user_id: int, problem_id: str) -> None:
    execute(
        """
        UPDATE users
        SET solved_count = (
                SELECT COUNT(DISTINCT problem_id)
                FROM submissions
                WHERE user_id = %s AND status = 'AC'
            ),
            submit_count = (
                SELECT COUNT(*)
                FROM submissions
                WHERE user_id = %s
            )
        WHERE id = %s
        """,
        (user_id, user_id, user_id),
    )
    execute(
        """
        UPDATE problems
        SET accepted_count = (
                SELECT COUNT(*)
                FROM submissions
                WHERE problem_id = %s AND status = 'AC'
            ),
            submit_count = (
                SELECT COUNT(*)
                FROM submissions
                WHERE problem_id = %s
            )
        WHERE id = %s
        """,
        (problem_id, problem_id, problem_id),
    )


async def process_one_submission(job: dict) -> None:
    sub_id = int(job["id"])
    prob_id = str(job["problem_id"])
    user_id = int(job["user_id"])
    lang = str(job["lang"])
    code = str(job["code"])

    prob = fetch_one(
        "SELECT time_limit_ms, memory_limit_mb FROM problems WHERE id = %s",
        (prob_id,),
    )
    if not prob:
        execute(
            "UPDATE submissions SET status = 'SE', compile_msg = '题目不存在', updated_at = NOW() WHERE id = %s",
            (sub_id,),
        )
        return

    testcases = await asyncio.to_thread(load_testcases_cached, prob_id)
    assert judge_semaphore is not None
    async with judge_semaphore:
        result = await asyncio.to_thread(
            judge_submission_sync,
            lang,
            code,
            testcases,
            int(prob["time_limit_ms"]),
            int(prob["memory_limit_mb"]),
        )

    execute(
        """
        UPDATE submissions
        SET status = %s,
            score = %s,
            time_ms = %s,
            memory_kb = %s,
            compile_msg = %s,
            details_json = %s,
            updated_at = NOW()
        WHERE id = %s
        """,
        (
            result["status"],
            int(result["score"]),
            int(result["time_ms"]),
            int(result["memory_kb"]),
            result["compile_msg"],
            json.dumps(result["details"], ensure_ascii=False),
            sub_id,
        ),
    )
    await asyncio.to_thread(_refresh_stats, user_id, prob_id)


async def drain_pending_queue() -> int:
    """Drain all PENDING submissions in Neon until empty, then return."""
    processed = 0
    while True:
        job = await asyncio.to_thread(claim_next_pending_submission)
        if not job:
            break
        try:
            await process_one_submission(job)
            processed += 1
        except Exception as exc:
            logger.exception("Error judging submission %s: %s", job.get("id"), exc)
            execute(
                "UPDATE submissions SET status = 'SE', compile_msg = %s, updated_at = NOW() WHERE id = %s",
                (f"Internal Judge Error: {exc}"[:1000], job["id"]),
            )
    return processed


async def _worker_loop() -> None:
    assert judge_wakeup_event is not None
    # Drain any recovered or pre-existing PENDING jobs on container boot
    try:
        await asyncio.to_thread(recover_stale_submissions)
        await drain_pending_queue()
    except Exception as exc:
        logger.warning("Startup queue check warning: %s", exc)

    while True:
        await judge_wakeup_event.wait()
        judge_wakeup_event.clear()
        try:
            await drain_pending_queue()
        except Exception as exc:
            logger.exception("Queue drain error: %s", exc)


def start_worker() -> None:
    global judge_wakeup_event, judge_semaphore, _worker_task
    judge_wakeup_event = asyncio.Event()
    judge_semaphore = asyncio.Semaphore(settings.judge_concurrency)
    _worker_task = asyncio.create_task(_worker_loop())


async def stop_worker() -> None:
    global _worker_task
    if _worker_task is not None:
        _worker_task.cancel()
        try:
            await _worker_task
        except asyncio.CancelledError:
            pass
        _worker_task = None
