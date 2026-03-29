import asyncio
import time
import random

from .cli import ARGS
from .auth_inject import load_auth_config

_last_request_time = 0.0
_active_requests = 0
_request_queue: list[asyncio.Event] = []


async def acquire_slot(config_path=None):
    global _last_request_time, _active_requests

    if ARGS["mode"] != "inject":
        return lambda: None

    try:
        config = load_auth_config(config_path)
    except (FileNotFoundError, Exception):
        return lambda: None

    rate_limit = config.get("rateLimit", {})
    max_concurrent = rate_limit.get("maxConcurrent", 1)
    min_interval = rate_limit.get("minIntervalMs", 1000) / 1000.0

    # Wait for concurrent slot
    while _active_requests >= max_concurrent:
        event = asyncio.Event()
        _request_queue.append(event)
        await event.wait()
    _active_requests += 1

    # Min interval + jitter
    now = time.monotonic()
    elapsed = now - _last_request_time
    jitter = random.randint(0, 499) / 1000.0
    required = min_interval + jitter

    if _last_request_time > 0 and elapsed < required:
        await asyncio.sleep(required - elapsed)
    _last_request_time = time.monotonic()

    def release():
        global _active_requests
        _active_requests -= 1
        if _request_queue:
            event = _request_queue.pop(0)
            event.set()

    return release


async def rate_limit_wait(config_path=None):
    release = await acquire_slot(config_path)
    release()


def get_active_count():
    return _active_requests


def reset_rate_limit_state():
    global _last_request_time, _active_requests
    _last_request_time = 0.0
    _active_requests = 0
    _request_queue.clear()
