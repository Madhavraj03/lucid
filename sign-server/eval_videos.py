"""
Test the OpenHands ISL models on real ISL videos.

For each video: MediaPipe Holistic -> 75 keypoints per frame (same as
OpenHands' extraction script) -> ISL model -> top-5 signs.
The expected sign is taken from the folder name ("55. Thank you").

Usage:
  OPENHANDS_DIR=... python eval_videos.py <videos_dir> <ckpt_root> <train_csv>
"""
import glob
import os
import re
import sys
import time

import cv2
import mediapipe as mp
import numpy as np

from isl_model import ISLModel


def holistic_keypoints(path, stride=1):
    """(T, 75, 2) array: 33 body + 21 left hand + 21 right hand, x/y in 0..1."""
    cap = cv2.VideoCapture(path)
    frames = []
    with mp.solutions.holistic.Holistic(static_image_mode=False, model_complexity=2) as hol:
        i = 0
        while True:
            ok, img = cap.read()
            if not ok:
                break
            i += 1
            if (i - 1) % stride:
                continue
            res = hol.process(cv2.cvtColor(img, cv2.COLOR_BGR2RGB))

            def pts(lm, n):
                return np.array([[p.x, p.y] for p in lm.landmark]) if lm else np.zeros((n, 2))

            frames.append(np.concatenate([
                pts(res.pose_landmarks, 33), pts(res.left_hand_landmarks, 21), pts(res.right_hand_landmarks, 21),
            ]))
    cap.release()
    return np.stack(frames)


def main(videos_dir, ckpt_root, train_csv):
    models = {
        "SL-GCN": ISLModel(os.path.join(ckpt_root, "include_slgcn/include/sl_gcn"), train_csv),
        "LSTM": ISLModel(os.path.join(ckpt_root, "include_lstm/include/lstm"), train_csv),
    }
    videos = sorted(glob.glob(os.path.join(videos_dir, "**/*.MOV"), recursive=True))
    score = {m: [0, 0] for m in models}  # top1, top5
    for v in videos:
        truth = re.sub(r"^\d+\.\s*", "", os.path.basename(os.path.dirname(v))).strip()
        t = time.time()
        kps = holistic_keypoints(v)
        hands = float(((kps[:, 33:54].sum((1, 2)) != 0) | (kps[:, 54:].sum((1, 2)) != 0)).mean())
        line = f"{truth:14s} {os.path.basename(v):14s} frames={len(kps):3d} hands-seen={hands:.0%} pose={time.time() - t:4.1f}s"
        for name, m in models.items():
            top = m.predict(kps, 5)
            norm = lambda s: re.sub(r"[^a-z]", "", s.lower())  # "Goodevening" == "Good evening"
            labels = [norm(g) for g, _ in top]
            want = norm(truth)
            score[name][0] += labels[0] == want
            score[name][1] += want in labels
            mark = "✓" if labels[0] == want else ("~" if want in labels else "✗")
            line += f" | {name}: {mark} {top[0][0]} ({top[0][1]:.0%})"
        print(line, flush=True)
    n = len(videos)
    for name, (t1, t5) in score.items():
        print(f"{name}: top-1 {t1}/{n} = {t1 / n:.0%}   top-5 {t5}/{n} = {t5 / n:.0%}")


if __name__ == "__main__":
    main(*sys.argv[1:4])
