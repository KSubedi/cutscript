"""Transcription endpoint using WhisperX."""

import logging
import shutil
from pathlib import Path
from typing import Optional
from uuid import uuid4

from fastapi import APIRouter, HTTPException, UploadFile, File, Query
from pydantic import BaseModel

from services.transcription import transcribe_audio
from services.diarization import diarize_and_label

logger = logging.getLogger(__name__)
router = APIRouter()
UPLOAD_DIR = Path(__file__).resolve().parents[1] / "uploads"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)


class TranscribeRequest(BaseModel):
    file_path: str
    model: str = "base"
    language: Optional[str] = None
    use_gpu: bool = True
    use_cache: bool = True
    diarize: bool = False
    hf_token: Optional[str] = None
    num_speakers: Optional[int] = None


@router.post("/upload")
async def upload_media(file: UploadFile = File(...)):
    try:
        suffix = Path(file.filename or "").suffix.lower()
        allowed = {".mp4", ".avi", ".mov", ".mkv", ".webm", ".m4a", ".wav", ".mp3", ".flac"}
        if suffix not in allowed:
            raise HTTPException(status_code=400, detail=f"Unsupported file type: {suffix or 'unknown'}")

        saved_path = UPLOAD_DIR / f"{uuid4().hex}{suffix}"
        with saved_path.open("wb") as out:
            shutil.copyfileobj(file.file, out)

        return {
            "file_path": str(saved_path),
            "original_name": file.filename,
            "size": saved_path.stat().st_size,
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Upload failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/uploads")
async def list_uploads(limit: int = Query(default=20, ge=1, le=200)):
    try:
        files = []
        for path in UPLOAD_DIR.glob("*"):
            if not path.is_file():
                continue
            stat = path.stat()
            files.append({
                "file_path": str(path),
                "name": path.name,
                "size": stat.st_size,
                "modified_at": stat.st_mtime,
            })

        files.sort(key=lambda x: x["modified_at"], reverse=True)
        return {"files": files[:limit]}
    except Exception as e:
        logger.error(f"List uploads failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/transcribe")
async def transcribe(req: TranscribeRequest):
    try:
        result = transcribe_audio(
            file_path=req.file_path,
            model_name=req.model,
            use_gpu=req.use_gpu,
            use_cache=req.use_cache,
            language=req.language,
        )

        if req.diarize and req.hf_token:
            result = diarize_and_label(
                transcription_result=result,
                audio_path=req.file_path,
                hf_token=req.hf_token,
                num_speakers=req.num_speakers,
                use_gpu=req.use_gpu,
            )

        return result

    except FileNotFoundError:
        raise HTTPException(status_code=404, detail=f"File not found: {req.file_path}")
    except Exception as e:
        logger.error(f"Transcription failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))
