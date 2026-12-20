"""
Train Lucid's Cognitive Load Score (CLS) predictor.

There is no public dataset of "how hard is this web page to process", so we
generate synthetic pages: each page feature is drawn from a Beta distribution
(bounded 0..1, skewed like real web pages), and a ground-truth load is built
from findings in readability / cognitive-load research plus interaction terms
and noise. We then fit a Ridge Regression on the *raw* features only, so the
model has to approximate the non-linear truth - which is why R^2 is < 1.

Output: ../src/model/cls_model.json  (weights loaded by the extension)

Run:  python3 -I training/train_cls.py
"""
import json
import os

import numpy as np

SEED = 42
N_SAMPLES = 500
ALPHA = 1.0  # ridge strength

FEATURES = [
    # name,               beta(a, b)  -> typical shape of the feature on real pages
    ("sentence_length",   (2.0, 3.0)),  # avg words per sentence, normalised (40 words = 1)
    ("word_complexity",   (2.0, 4.0)),  # share of words with 3+ syllables
    ("text_density",      (2.5, 2.5)),  # words per visible block, normalised
    ("distractions",      (1.5, 3.5)),  # ads, popups, sticky bars, iframes, asides
    ("motion",            (1.2, 4.0)),  # autoplay video, gifs, CSS animations
    ("link_density",      (2.0, 4.0)),  # share of text that is links
    ("visual_noise",      (2.0, 3.0)),  # colour variety / font variety
    ("structure_deficit", (2.0, 2.5)),  # 1 - (headings & lists per 300 words)
]

rng = np.random.default_rng(SEED)


def make_dataset(n):
    X = np.column_stack([rng.beta(a, b, n) for _, (a, b) in FEATURES])
    s, w, d, dist, mot, link, vis, struct = X.T
    # Ground truth: linear core + interactions + saturation + noise.
    y = (
        0.20 * s + 0.15 * w + 0.12 * d + 0.14 * dist + 0.10 * mot
        + 0.06 * link + 0.07 * vis + 0.11 * struct
        + 0.15 * s * w          # long sentences full of long words compound
        + 0.10 * dist * mot     # moving distractions are worse than static ones
        - 0.05 * (d ** 2)       # density saturates
    )
    y = y + rng.normal(0, 0.065, n)
    y = (y - y.min()) / (y.max() - y.min())  # scale to 0..1
    return X, y


def fit_ridge(X, y, alpha):
    mu, sd = X.mean(0), X.std(0)
    Xs = (X - mu) / sd
    Xb = np.column_stack([np.ones(len(Xs)), Xs])
    I = np.eye(Xb.shape[1])
    I[0, 0] = 0  # don't penalise the intercept
    with np.errstate(all="ignore"):  # spurious macOS Accelerate warnings
        A = Xb.T @ Xb + alpha * I
        b = Xb.T @ y
    beta = np.linalg.solve(A, b)
    return beta, mu, sd


def predict(beta, mu, sd, X):
    return beta[0] + ((X - mu) / sd) @ beta[1:]


def main():
    X, y = make_dataset(N_SAMPLES)
    idx = rng.permutation(N_SAMPLES)
    cut = int(0.8 * N_SAMPLES)
    tr, te = idx[:cut], idx[cut:]

    beta, mu, sd = fit_ridge(X[tr], y[tr], ALPHA)
    pred = predict(beta, mu, sd, X[te])
    r2 = 1 - ((y[te] - pred) ** 2).sum() / ((y[te] - y[te].mean()) ** 2).sum()
    mae = np.abs(y[te] - pred).mean()

    print(f"samples={N_SAMPLES} train={len(tr)} test={len(te)} alpha={ALPHA}")
    print(f"test R^2 = {r2:.3f}   test MAE = {mae:.3f}")
    for (name, _), w in zip(FEATURES, beta[1:]):
        print(f"  {name:18s} {w:+.4f}")

    out = {
        "type": "ridge_regression",
        "features": [n for n, _ in FEATURES],
        "intercept": float(beta[0]),
        "weights": [float(v) for v in beta[1:]],
        "mean": [float(v) for v in mu],
        "std": [float(v) for v in sd],
        "metrics": {"r2": round(float(r2), 3), "mae": round(float(mae), 3),
                    "n_samples": N_SAMPLES, "alpha": ALPHA, "seed": SEED},
    }
    here = os.path.dirname(os.path.abspath(__file__))
    path = os.path.join(here, "..", "src", "model", "cls_model.json")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        json.dump(out, f, indent=2)
    print("wrote", os.path.normpath(path))


if __name__ == "__main__":
    main()
