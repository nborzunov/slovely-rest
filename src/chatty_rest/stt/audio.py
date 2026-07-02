from __future__ import annotations

from io import BytesIO

import numpy as np
from pydub import AudioSegment


def ogg_bytes_to_mono_float32(audio_bytes: bytes, sample_rate: int = 16000) -> np.ndarray:
    segment = AudioSegment.from_file(BytesIO(audio_bytes), format="ogg")
    segment = segment.set_frame_rate(sample_rate).set_channels(1)
    samples = np.array(segment.get_array_of_samples(), dtype=np.float32)
    return samples / 32768.0
