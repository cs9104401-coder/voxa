"""
Voxa Kokoro TTS server — runs on 127.0.0.1:8001 (default).
Exposes POST /v1/audio/speech (OpenAI-compatible subset) and GET /health.

The model ONNX file and voice .bin files must already be present in the
paths passed via --model-path and --voices-dir; this server never downloads
anything.  The Node.js layer (lib/tts-kokoro.cjs) handles consent and
download before spawning this process.

Circuit breaker: after TTS_CIRCUIT_FAILURES consecutive synthesis errors the
server sets its health to "error" and returns 503 for synthesis requests until
it is restarted.  Health checks always return 200.
"""
from __future__ import annotations

import argparse
import asyncio
import hmac
import io
import logging
import os
import time
from contextlib import asynccontextmanager
from typing import Any

# Configure logging before any imports that might log at import time.
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("voxa.kokoro")

import soundfile as sf  # noqa: E402
import uvicorn  # noqa: E402
from fastapi import FastAPI, HTTPException, Request  # noqa: E402
from fastapi.responses import JSONResponse, Response  # noqa: E402
from pydantic import BaseModel  # noqa: E402

SERVER_TOKEN = os.getenv("VOXA_KOKORO_TOKEN", "").strip()

# kokoro_onnx is imported lazily inside _load_model() so startup is instant
# and import errors surface as a clean 503 rather than a crash.

# ── Constants ─────────────────────────────────────────────────────────────────
MAX_TEXT_CHARS = 2000
TTS_CIRCUIT_FAILURES = 3      # consecutive failures before circuit opens
DEFAULT_SAMPLE_RATE = 24000   # Kokoro-82M native output rate


# ── Global state ─────────────────────────────────────────────────────────────
class _State:
    model: Any = None                  # Kokoro instance or None
    model_path: str = ""
    voices_file: str = ""
    load_error: str = ""
    loading: bool = False
    consecutive_failures: int = 0
    circuit_open: bool = False
    synth_lock: asyncio.Lock | None = None


_state = _State()


# ── Model loading ─────────────────────────────────────────────────────────────

def _load_model_sync(model_path: str, voices_file: str) -> Any:
    """Load Kokoro from disk.  Runs in a thread pool."""
    from kokoro_onnx import Kokoro  # type: ignore[import-untyped]
    logger.info("Loading Kokoro model from %s", model_path)
    model = Kokoro(model_path, voices_path=voices_file)
    logger.info("Kokoro model ready")
    return model


async def _ensure_model() -> Any:
    """Return the loaded model, loading it lazily on first call."""
    if _state.model is not None:
        return _state.model
    if _state.load_error:
        raise RuntimeError(_state.load_error)
    if _state.loading:
        # Another coroutine is already loading; wait briefly.
        for _ in range(120):
            await asyncio.sleep(0.5)
            if _state.model is not None:
                return _state.model
            if _state.load_error:
                raise RuntimeError(_state.load_error)
        raise RuntimeError("Kokoro model loading timed out.")
    _state.loading = True
    try:
        model = await asyncio.to_thread(_load_model_sync, _state.model_path, _state.voices_file)
        _state.model = model
        _state.load_error = ""
        return model
    except Exception as exc:
        _state.load_error = str(exc) or exc.__class__.__name__
        logger.exception("Kokoro model load failed")
        raise RuntimeError(_state.load_error) from exc
    finally:
        _state.loading = False


# ── Synthesis ─────────────────────────────────────────────────────────────────

def _synthesize_sync(model: Any, text: str, voice: str, speed: float) -> bytes:
    """Run Kokoro synthesis and encode result as WAV.  Runs in a thread pool."""
    # Extract language code from voice ID and map to espeak codes
    # Kokoro uses one-letter codes: a=American English, b=British English, etc.
    # kokoro-onnx expects espeak codes: en-us, en-gb, etc.
    lang_code = voice.split('_')[0][0] if '_' in voice else 'a'

    # Map Kokoro language codes to espeak codes
    # Based on known mappings from testing:
    # a → en-us, b → en-gb, h → hi
    # Other mappings are not confirmed, default to 'en-us'
    lang_map = {
        'a': 'en-us',  # American English
        'b': 'en-gb',  # British English
        'h': 'hi',     # Hindi
        # Not confirmed mappings - use defaults based on likely espeak codes
        'e': 'es-es',  # Spanish (Spain) - NOT CONFIRMED
        'f': 'fr-fr',  # French (France) - NOT CONFIRMED
        'i': 'it-it',  # Italian - NOT CONFIRMED
        'j': 'ja',     # Japanese - NOT CONFIRMED
        'p': 'pt-br',  # Brazilian Portuguese - NOT CONFIRMED
        'z': 'zh-cn',  # Mandarin Chinese - NOT CONFIRMED
    }

    lang = lang_map.get(lang_code, 'en-us')
    samples, sample_rate = model.create(text, voice=voice, speed=speed, lang=lang)
    buf = io.BytesIO()
    sf.write(buf, samples, sample_rate, format="WAV", subtype="PCM_16")
    return buf.getvalue()


# ── FastAPI app ───────────────────────────────────────────────────────────────

@asynccontextmanager
async def lifespan(application: FastAPI):
    _state.synth_lock = asyncio.Lock()
    # Begin loading the model in the background immediately so the first
    # synthesis request does not have to wait for the full load.
    asyncio.create_task(_ensure_model())
    try:
        yield
    finally:
        _state.model = None


app = FastAPI(title="Voxa Kokoro TTS", lifespan=lifespan)


@app.middleware("http")
async def require_token(request: Request, call_next):
    if SERVER_TOKEN and request.url.path != "/health":
        supplied = request.headers.get("x-voxa-token", "")
        if not hmac.compare_digest(supplied.encode("utf-8"), SERVER_TOKEN.encode("utf-8")):
            return JSONResponse({"detail": "Unauthorized."}, status_code=401)
    return await call_next(request)


class SpeechRequest(BaseModel):
    input: str
    voice: str = "af_heart"
    speed: float = 1.0
    # response_format is accepted but ignored — we always return WAV.
    response_format: str = "wav"


@app.get("/health")
def health() -> dict[str, Any]:
    loading = _state.loading or (_state.model is None and not _state.load_error and not _state.circuit_open)
    if _state.circuit_open:
        status = "error"
    elif _state.model is not None:
        status = "ready"
    elif _state.load_error:
        status = "error"
    elif loading:
        status = "loading"
    else:
        status = "idle"
    return {
        "ok": _state.model is not None and not _state.circuit_open,
        "status": status,
        "load_error": _state.load_error,
        "circuit_open": _state.circuit_open,
        "consecutive_failures": _state.consecutive_failures,
        "pid": os.getpid(),
    }


@app.post("/v1/audio/speech")
async def synthesize(req: SpeechRequest) -> Response:
    # Circuit breaker: too many consecutive failures — refuse requests.
    if _state.circuit_open:
        raise HTTPException(
            status_code=503,
            detail="Kokoro TTS circuit breaker is open after repeated failures. Restart the server."
        )

    # Input validation.
    text = req.input.strip()
    if not text:
        raise HTTPException(status_code=400, detail="input must not be empty.")
    if len(text) > MAX_TEXT_CHARS:
        raise HTTPException(
            status_code=400,
            detail=f"input exceeds the {MAX_TEXT_CHARS}-character limit."
        )
    speed = float(req.speed)
    if speed < 0.5 or speed > 2.0:
        raise HTTPException(status_code=400, detail="speed must be between 0.5 and 2.0.")
    voice = str(req.voice).strip() or "af_heart"
    if len(voice) > 60:
        raise HTTPException(status_code=400, detail="voice name too long.")

    # Ensure model is loaded.
    try:
        model = await _ensure_model()
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    # Serialize synthesis (Kokoro ONNX is not thread-safe for concurrent calls).
    assert _state.synth_lock is not None
    async with _state.synth_lock:
        try:
            wav_bytes = await asyncio.to_thread(_synthesize_sync, model, text, voice, speed)
            # Reset circuit breaker on success.
            _state.consecutive_failures = 0
            return Response(content=wav_bytes, media_type="audio/wav")
        except Exception as exc:
            _state.consecutive_failures += 1
            logger.error(
                "Synthesis failed (%d consecutive): %s",
                _state.consecutive_failures,
                exc,
            )
            if _state.consecutive_failures >= TTS_CIRCUIT_FAILURES:
                _state.circuit_open = True
                logger.error("Kokoro circuit breaker opened after %d failures.", TTS_CIRCUIT_FAILURES)
            raise HTTPException(status_code=500, detail=str(exc)) from exc


# ── Entry point ───────────────────────────────────────────────────────────────

def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Voxa Kokoro TTS server.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=int(os.getenv("KOKORO_PORT", "8001")))
    parser.add_argument(
        "--model-path",
        default=os.getenv("KOKORO_MODEL_PATH", ""),
        help="Absolute path to model_quantized.onnx.",
    )
    parser.add_argument(
        "--voices-file",
        default=os.getenv("KOKORO_VOICES_FILE", ""),
        help="Absolute path to voices-v1.0.bin.",
    )
    parser.add_argument(
        "--provider",
        choices=("cpu", "cuda"),
        default=os.getenv("KOKORO_PROVIDER", "cpu"),
        help="Execution provider preference. Falls back to CPU when CUDA is unavailable.",
    )
    return parser.parse_args()


def _select_provider(preference: str) -> str:
    """Return an ONNX provider this installation can actually run.

    kokoro-onnx reads ONNX_PROVIDER when it creates the inference session. If
    CUDA was requested but this onnxruntime build has no CUDA provider, passing
    it through would make the model fail to load, so fall back to CPU loudly.
    """
    try:
        import onnxruntime as rt  # type: ignore[import-untyped]
        available = rt.get_available_providers()
    except Exception as exc:  # pragma: no cover - import failure reports itself
        logger.warning("Could not inspect ONNX providers: %s", exc)
        available = []
    requested = "CUDAExecutionProvider" if preference == "cuda" else "CPUExecutionProvider"
    if requested not in available:
        if preference == "cuda":
            logger.warning(
                "CUDA was requested but is not available (providers=%s); using CPU.",
                available,
            )
        return "CPUExecutionProvider"
    return requested


def main() -> None:
    args = _parse_args()
    if not args.model_path:
        raise SystemExit("--model-path is required.")
    if not args.voices_file:
        raise SystemExit("--voices-file is required.")
    if not os.path.isfile(args.model_path):
        raise SystemExit(f"Model file not found: {args.model_path}")
    if not os.path.isfile(args.voices_file):
        raise SystemExit(f"Voices file not found: {args.voices_file}")

    _state.model_path = os.path.abspath(args.model_path)
    _state.voices_file = os.path.abspath(args.voices_file)
    provider = _select_provider(args.provider)
    os.environ["ONNX_PROVIDER"] = provider

    logger.info(
        "Kokoro TTS server starting on %s:%d  model=%s  voices_file=%s  provider=%s",
        args.host, args.port, _state.model_path, _state.voices_file, provider,
    )
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning", access_log=False)


if __name__ == "__main__":
    main()
