#!/usr/bin/env python3
import argparse
import json
import os
import re
import subprocess
import sys
import time

OMP_TOKEN_RE = re.compile(r"""(?:^|[\s/'"])omp(?:[\s'"]|$)""", re.IGNORECASE)


def empty_session():
    return {
        "exists": False,
        "mtime": 0.0,
        "user_count": 0,
        "last_role": None,
        "last_stop_reason": None,
        "stop_error_kind": None,
        "error_message": None,
        "last_event_at": None,
        "last_assistant_text": "",
        "pending_jobs": {},
        "pending_ask_id": None,
    }


def extract_text_content(content):
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts = []
        for item in content:
            if (
                isinstance(item, dict)
                and item.get("type") == "text"
                and isinstance(item.get("text"), str)
            ):
                parts.append(item["text"])
        return "\n".join(parts).strip()
    return ""


def inspect_panes():
    try:
        proc = subprocess.run(
            ["tern", "inspect", "--json"],
            capture_output=True,
            text=True,
            timeout=15,
        )
    except Exception:
        return None
    if proc.returncode != 0:
        return None
    try:
        data = json.loads(proc.stdout)
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None
    panes = data.get("panes")
    if not isinstance(panes, list):
        return None
    return panes


def find_pane(panes, block):
    target = str(block)
    for pane in panes:
        if not isinstance(pane, dict):
            continue
        if str(pane.get("pane")) == target or str(pane.get("block")) == target:
            return pane
    return None


def is_omp_pane(pane):
    if pane.get("omp_session_file"):
        return True
    parts = []
    for key in ("program", "command"):
        val = pane.get(key)
        if isinstance(val, str) and val:
            parts.append(val)
    args = pane.get("args")
    if isinstance(args, list):
        parts.extend(str(item) for item in args)
    if not parts:
        return False
    return bool(OMP_TOKEN_RE.search(" ".join(parts)))


def parse_session_jsonl(path):
    state = empty_session()
    if not path or not isinstance(path, str):
        return state
    try:
        mtime = os.path.getmtime(path)
        with open(path, "r", encoding="utf-8", errors="replace") as fp:
            lines = fp.readlines()
    except OSError:
        return state

    state["exists"] = True
    state["mtime"] = mtime
    pending_jobs = {}
    pending_ask_id = None
    user_count = 0
    last_role = None
    last_stop_reason = None
    stop_error_kind = None
    error_message = None
    last_event_at = None
    last_assistant_text = ""

    for raw in lines:
        line = raw.strip()
        if not line:
            continue
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if not isinstance(entry, dict):
            continue
        ts = entry.get("timestamp")
        if ts is not None:
            last_event_at = ts
        entry_type = entry.get("type")
        if entry_type == "message":
            msg = entry.get("message") if isinstance(entry.get("message"), dict) else entry
            if ts is None and msg.get("timestamp") is not None:
                last_event_at = msg.get("timestamp")
            role = msg.get("role")
            if role == "user":
                user_count += 1
                last_role = "user"
                last_stop_reason = None
                stop_error_kind = None
                error_message = None
                pending_ask_id = None
            elif role == "assistant":
                last_role = "assistant"
                stop_reason = msg.get("stopReason")
                last_stop_reason = stop_reason
                if stop_reason == "error":
                    if stop_error_kind != "provider_refusal":
                        stop_error_kind = "assistant_error"
                    if msg.get("errorMessage"):
                        error_message = msg.get("errorMessage")
                else:
                    stop_error_kind = None
                    error_message = None
                content = msg.get("content")
                text_parts = []
                if isinstance(content, str):
                    text_parts.append(content)
                elif isinstance(content, list):
                    for item in content:
                        if not isinstance(item, dict):
                            continue
                        item_type = item.get("type")
                        if item_type == "text" and isinstance(item.get("text"), str):
                            text_parts.append(item["text"])
                        elif (
                            stop_reason == "toolUse"
                            and item_type == "toolCall"
                            and item.get("name") == "ask"
                        ):
                            pending_ask_id = item.get("id") or "ask"
                last_assistant_text = "\n".join(text_parts).strip()
            elif role == "toolResult":
                last_role = "toolResult"
                last_stop_reason = None
                tcid = msg.get("toolCallId")
                if pending_ask_id is not None and (
                    tcid == pending_ask_id or msg.get("toolName") == "ask"
                ):
                    pending_ask_id = None
                details = msg.get("details")
                if isinstance(details, dict):
                    async_info = details.get("async")
                    if (
                        isinstance(async_info, dict)
                        and async_info.get("state") == "running"
                        and tcid
                    ):
                        pending_jobs[tcid] = {
                            "jobId": async_info.get("jobId"),
                            "toolName": msg.get("toolName"),
                        }
                    if details.get("source") == "assistant_stop_error":
                        text_content = extract_text_content(msg.get("content"))
                        error_msg = details.get("upstreamError") or text_content
                        if stop_error_kind != "provider_refusal":
                            stop_error_kind = "assistant_error"
                            if error_msg:
                                error_message = error_msg
                        elif error_msg and (
                            not error_message or error_message == "provider_refusal"
                        ):
                            error_message = error_msg
        elif entry_type == "custom":
            custom_type = entry.get("customType")
            data = entry.get("data")
            if custom_type == "job_result":
                tcid = data.get("toolCallId") if isinstance(data, dict) else None
                if tcid:
                    pending_jobs.pop(tcid, None)
            elif custom_type == "provider_refusal":
                data_dict = data if isinstance(data, dict) else {}
                refusal_error = data_dict.get("errorMessage") or "provider_refusal"
                stop_error_kind = "provider_refusal"
                error_message = refusal_error

    state["user_count"] = user_count
    state["last_role"] = last_role
    state["last_stop_reason"] = last_stop_reason
    state["stop_error_kind"] = stop_error_kind
    state["error_message"] = error_message
    state["last_event_at"] = last_event_at
    state["last_assistant_text"] = last_assistant_text
    state["pending_jobs"] = pending_jobs
    state["pending_ask_id"] = pending_ask_id
    return state


def emit_and_exit(status, exit_code, block, last_pane, last_session, started):
    pending_list = [
        {
            "toolCallId": tcid,
            "jobId": info.get("jobId"),
            "toolName": info.get("toolName"),
        }
        for tcid, info in last_session["pending_jobs"].items()
    ]
    payload = {
        "status": status,
        "block": str(block),
        "exited": last_pane.get("exited") if isinstance(last_pane, dict) else None,
        "working": last_pane.get("working") if isinstance(last_pane, dict) else None,
        "quiet_ms": last_pane.get("quiet_ms") if isinstance(last_pane, dict) else None,
        "omp_session_file": (
            last_pane.get("omp_session_file") if isinstance(last_pane, dict) else None
        ),
        "user_count": last_session["user_count"],
        "last_stop_reason": last_session["last_stop_reason"],
        "error_message": last_session["error_message"],
        "last_event_at": last_session["last_event_at"],
        "pending_jobs": pending_list,
        "blocked_ask": last_session["pending_ask_id"] is not None,
        "elapsed_sec": round(time.monotonic() - started, 3),
    }
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    sys.exit(exit_code)


def parse_args():
    parser = argparse.ArgumentParser(prog="tern-watch-pane.sh")
    parser.add_argument("block")
    parser.add_argument("--mode", choices=("auto", "omp", "exit"), default="auto")
    parser.add_argument("--since", type=float, default=0.0)
    parser.add_argument("--baseline-users", type=int, default=0)
    parser.add_argument("--interval", type=float, default=3.0)
    parser.add_argument("--settle", type=int, default=2)
    parser.add_argument("--timeout", type=float, default=1200.0)
    return parser.parse_args()


def main():
    args = parse_args()
    started = time.monotonic()
    settle = max(1, args.settle)
    interval = max(0.01, args.interval)
    seen_working = False
    idle_streak = 0
    missing_streak = 0
    fail_streak = 0
    last_pane = None
    last_session = empty_session()

    while True:
        panes = inspect_panes()
        if panes is None:
            fail_streak += 1
            if fail_streak >= 12:
                emit_and_exit("inspect_failed", 2, args.block, last_pane, last_session, started)
        else:
            fail_streak = 0
            pane = find_pane(panes, args.block)
            if pane is None:
                missing_streak += 1
                if missing_streak >= 6:
                    emit_and_exit("gone", 0, args.block, last_pane, last_session, started)
            else:
                missing_streak = 0
                last_pane = pane
                sfile = pane.get("omp_session_file")
                session = parse_session_jsonl(sfile)
                last_session = session
                if pane.get("exited") is not None:
                    emit_and_exit("exited", 0, args.block, last_pane, last_session, started)

                working = bool(pane.get("working"))
                quiet_ms = pane.get("quiet_ms")
                omp_active = args.mode == "omp" or (
                    args.mode == "auto" and is_omp_pane(pane)
                )

                if args.mode == "exit":
                    idle_streak = 0
                elif omp_active:
                    if session["exists"]:
                        if session["pending_ask_id"] is not None and (
                            (quiet_ms or 0) >= 5000 or not working
                        ):
                            emit_and_exit(
                                "blocked_ask", 0, args.block, last_pane, last_session, started
                            )
                        if working:
                            seen_working = True
                            idle_streak = 0
                        else:
                            stop_reason = session["last_stop_reason"]
                            stop_error_kind = session["stop_error_kind"]
                            valid_stop = stop_reason in ("stop", "length", "error")
                            has_stop_error = bool(stop_error_kind)
                            progressed = (
                                session["user_count"] > args.baseline_users
                                or (seen_working and (valid_stop or has_stop_error))
                                or (
                                    args.since > 0
                                    and session["mtime"] >= args.since
                                    and session["user_count"] > 0
                                )
                            )
                            if session["pending_jobs"]:
                                idle_streak = 0
                            elif has_stop_error:
                                if progressed:
                                    idle_streak += 1
                                    if idle_streak >= settle:
                                        emit_and_exit(
                                            stop_error_kind,
                                            0,
                                            args.block,
                                            last_pane,
                                            last_session,
                                            started,
                                        )
                                else:
                                    idle_streak = 0
                            elif session["last_role"] != "assistant" or not valid_stop:
                                idle_streak = 0
                            elif progressed:
                                idle_streak += 1
                                if idle_streak >= settle:
                                    status = (
                                        "assistant_error"
                                        if stop_reason == "error"
                                        else "done"
                                    )
                                    emit_and_exit(
                                        status,
                                        0,
                                        args.block,
                                        last_pane,
                                        last_session,
                                        started,
                                    )
                            else:
                                idle_streak = 0
                    else:
                        if working:
                            seen_working = True
                            idle_streak = 0
                        elif seen_working:
                            idle_streak += 1
                            if idle_streak >= max(settle, 3):
                                emit_and_exit(
                                    "idle_after_work",
                                    0,
                                    args.block,
                                    last_pane,
                                    last_session,
                                    started,
                                )
                        else:
                            idle_streak = 0
                else:
                    if working:
                        seen_working = True
                        idle_streak = 0
                    elif seen_working:
                        idle_streak += 1
                        if idle_streak >= max(settle, 3):
                            emit_and_exit(
                                "idle_after_work",
                                0,
                                args.block,
                                last_pane,
                                last_session,
                                started,
                            )
                    else:
                        idle_streak = 0

        elapsed = time.monotonic() - started
        if args.timeout > 0 and elapsed >= args.timeout:
            emit_and_exit("timeout", 124, args.block, last_pane, last_session, started)
        sleep_sec = interval if args.timeout <= 0 else min(interval, max(0.0, args.timeout - elapsed))
        if sleep_sec > 0:
            time.sleep(sleep_sec)


if __name__ == "__main__":
    main()
