"""Track raw RGB frames from stdin with MediaPipe's pose landmarker (the same model and version the
app pins) and print one JSON line per frame: world points, picture points, visibility.

Usage: track.py MODEL WIDTH HEIGHT FPS   (frames: WIDTH*HEIGHT*3 bytes each, RGB, on stdin)
"""
import json, sys, time
import numpy as np
import mediapipe as mp
from mediapipe.tasks.python import BaseOptions, vision

model, w, h, fps = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), float(sys.argv[4])
opts = vision.PoseLandmarkerOptions(
    base_options=BaseOptions(model_asset_path=model, delegate=BaseOptions.Delegate.CPU),
    running_mode=vision.RunningMode.VIDEO, num_poses=2,
    min_pose_detection_confidence=0.5, min_pose_presence_confidence=0.5, min_tracking_confidence=0.5)
size = w * h * 3
with vision.PoseLandmarker.create_from_options(opts) as lm:
    i = 0
    out = sys.stdout
    while True:
        buf = sys.stdin.buffer.read(size)
        if len(buf) < size:
            break
        img = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.frombuffer(buf, np.uint8).reshape(h, w, 3))
        t0 = time.perf_counter()
        r = lm.detect_for_video(img, int(round(i * 1000 / fps)))
        ms = (time.perf_counter() - t0) * 1000
        poses = []
        for wl, il in zip(r.pose_world_landmarks, r.pose_landmarks):
            poses.append({
                "world": [round(v, 4) for p in wl for v in (p.x, p.y, p.z)],
                "image": [round(v, 5) for p in il for v in (p.x, p.y, p.z)],
                "vis": [round(p.visibility or 0, 3) for p in il],
            })
        out.write(json.dumps({"t": i / fps, "ms": round(ms, 1), "poses": poses}) + "\n")
        out.flush()
        i += 1
