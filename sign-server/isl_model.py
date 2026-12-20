"""
Load an AI4Bharat OpenHands pretrained pose model and predict a sign from
MediaPipe Holistic keypoints. Two languages are supported:
  ISL: INCLUDE, 263 signs   (metadata = train_include.csv)
  ASL: WLASL2000, 2000 signs (metadata = asl2000.json)

Input to predict(): keypoints of shape (T, 75, 2|3) in MediaPipe order
  [33 body pose] + [21 left hand] + [21 right hand], x/y normalised 0..1
  (this is exactly what OpenHands' scripts/mediapipe_extract.py saves).
"""
import json
import os
import re
import sys

import numpy as np
import omegaconf
import pandas as pd
import torch

OPENHANDS_DIR = os.environ.get("OPENHANDS_DIR")
if OPENHANDS_DIR:
    sys.path.insert(0, OPENHANDS_DIR)
from openhands.models.loader import load_encoder, load_decoder  # noqa: E402
from openhands.models.network import Network  # noqa: E402

# Same presets as openhands.datasets.pose_transforms
MINIMAL_27 = [0, 2, 5, 11, 12, 13, 14, 33, 37, 38, 41, 42, 45, 46, 49, 50, 53, 54, 58, 59, 62, 63, 66, 67, 70, 71, 74]
SHOULDERS = (3, 4)  # indexes inside MINIMAL_27


class ISLModel:
    def __init__(self, ckpt_dir, metadata_csv):
        cfg_path = os.path.join(ckpt_dir, "config.yaml")
        ckpt = [f for f in os.listdir(ckpt_dir) if f.endswith(".ckpt")][0]
        self.cfg = omegaconf.OmegaConf.load(cfg_path)

        # Label order must match how OpenHands built the trained head.
        if metadata_csv.endswith(".json"):  # WLASL: sorted gloss names
            with open(metadata_csv) as f:
                self.raw_glosses = sorted(e["gloss"] for e in json.load(f))
            self.glosses = list(self.raw_glosses)
        else:  # INCLUDE: sorted raw "N. word" labels
            df = pd.read_csv(metadata_csv)
            self.raw_glosses = sorted(set(df["Word"]))
            self.glosses = [re.sub(r"^\d+\.\s*", "", g).strip() for g in self.raw_glosses]

        in_channels = 2  # x, y (no z, no confidence) — OpenHands default for pose
        encoder = load_encoder(self.cfg.model.encoder, in_channels)
        decoder = load_decoder(self.cfg.model.decoder, len(self.glosses), encoder)
        self.net = Network(encoder, decoder)

        state = torch.load(os.path.join(ckpt_dir, ckpt), map_location="cpu", weights_only=False)["state_dict"]
        state = {k.removeprefix("model."): v for k, v in state.items()}
        missing, unexpected = self.net.load_state_dict(state, strict=False)
        if missing or unexpected:
            raise RuntimeError(f"checkpoint mismatch: missing={missing[:5]} unexpected={unexpected[:5]}")
        self.net.eval()

    @staticmethod
    def preprocess(kps):
        x = torch.tensor(np.asarray(kps, dtype=np.float32)[:, :, :2])  # (T, 75, 2)
        x = x[:, MINIMAL_27, :]                                         # (T, 27, 2)
        p1, p2 = x[:, SHOULDERS[0]], x[:, SHOULDERS[1]]
        center = ((p1 + p2) / 2).mean(0)
        dist = torch.sqrt(((p1 - p2) ** 2).sum(-1)).mean()
        if dist > 0:
            x = (x - center) / dist
        return x.permute(2, 0, 1).unsqueeze(0)                          # (1, C, T, V)

    @torch.no_grad()
    def predict(self, kps, top_k=5):
        logits = self.net(self.preprocess(kps))
        probs = torch.softmax(logits, -1)[0]
        p, i = probs.topk(top_k)
        return [(self.glosses[j], float(q)) for q, j in zip(p, i)]


SignModel = ISLModel  # it handles both languages
