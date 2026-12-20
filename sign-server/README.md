# Lucid sign-server: sign language recognition

Uses AI4Bharat's pretrained **OpenHands SL-GCN** models with **MediaPipe Holistic** tracking. Two languages:

| Language | Dataset | Words | Held-out clips correct (top-1 / in top-5) |
|---|---|---|---|
| **ISL** (Indian) | INCLUDE | 263 | 8/9 · 9/9 |
| **ASL** (American) | WLASL2000 | 2000 | 7/25 · 13/25 |

ASL and ISL are different languages, so pick the one the person is actually signing. The ASL model is less accurate because it has to choose between 2,000 words. Many of its misses are near-synonyms that share almost the same sign: pretty→beautiful, cruel→mean, graduation→graduate, explain→describe.

## Setup

```bash
git clone --depth 1 https://github.com/AI4Bharat/OpenHands.git
python3 -m venv venv && ./venv/bin/pip install -r requirements.txt
mkdir ckpt && cd ckpt
for f in include_metadata include_slgcn wlasl_metadata wlasl_slgcn; do
  curl -LO https://github.com/AI4Bharat/OpenHands/releases/download/checkpoints_v1/$f.zip && unzip -q $f.zip -d $f
done
cd ..
```

The server loads whichever models it finds in `ckpt/` (ISL, ASL or both).

## Use it from the Lucid extension

Start this server, then on the call tab click **Lucid → 🤟 Caption a signer on this tab** and choose **ASL** or **ISL** at the top of the window.

**How the extension reads signs:** it watches how fast the signer's wrists move. A sign starts when the hands start moving and ends when they pause for about 0.35 s. The whole sign is then classified at once, the way the models were trained. A word is shown if the model is at least 50% sure; otherwise it shows "word? (not sure)". Signing without pauses is cut into 3.5 s pieces, which is less accurate.

### Extension test (fake 4-person call video, signer in a 960×540 tile, real-time playback)

| Test | Result |
|---|---|
| ISL, 4 signs with short pauses | **4/4** (Good night, Thank you, Pleased, Good evening; 96–100% confidence) |
| ASL, 6 signs with short pauses | **3/6** right (Always, Farmer, Hospital), 1 wrong word (Detach for Quit), 1 held back as unsure, 1 missed |
| ISL, same 4 signs with no pauses | 2/4 |

Earlier, the extension looked at a sliding 2-second window. Live, that got only 1 of 4 ASL signs, because it cut signs like FARMER (FARM + PERSON) in half. The extension window does the same thing as the page below, but captures the call tab directly and shows captions on the call page. See the main README.

## Live sign captions  (standalone page)

```bash
OPENHANDS_DIR=$PWD/OpenHands ./venv/bin/python server.py --ckpt ckpt
```

Open **http://localhost:8770** in Chrome.

1. Join the call (Google Meet, Zoom, Teams) in another tab or app.
2. Click **Share screen** and pick that tab or window.
3. Drag a box around the person who is signing.
4. Captions appear continuously, with a transcript and timestamps. **Pop out captions** opens a small floating window that stays above the call (Chrome 116+).

How it decides on a word:
- It keeps the last 2 seconds of hand and body points and asks the model every 0.3 s.
- A word is shown once it wins 3 checks in a row at ≥90% confidence (adjustable).
- Nothing is guessed while the signer's hands are down or still.
- Frames are read with `MediaStreamTrackProcessor`, so captions keep running while you look at the call in another tab.

Tips: pin or spotlight the signer so their tile is big, and make sure their head, shoulders and both hands are visible.

### Test

A fake 4-person call was made with ffmpeg: a 1920×1080 grid with 960×540 tiles. One tile has a signer doing *Good night, Thank you, Pleased, Good evening* back to back, with 1.5 s of standing still before and after. The box was drawn around that tile, and the video played in real time (about 18 fps tracking).

- **Result: 3 of 4 signs, no false words** ("Thank you · Pleased · Good evening").
- "Good night" was read as "Pleased". That clip is the hardest of the set: it also fails in the Python test at 640px and only works at 1280px. A bigger tile helps.
- Before the 3-in-a-row and stillness rules were added, a false "It" appeared as the hands rose into the first sign.
- **Not tested here:** a real screen share of a real call (screen sharing needs a person to pick the window), and real signers outside the INCLUDE dataset.

To repeat the test: start the server with `--videos DIR` and open `/?video=<file>&wait=1`.

## Webcam test page

```bash
OPENHANDS_DIR=$PWD/OpenHands ./venv/bin/python server.py --ckpt ckpt
```

Open **http://localhost:8770/test** in Chrome, click **Start webcam** and allow camera access.

- **Record one sign:** 3-2-1 countdown, then a 3-second recording. Shows the top 5 guesses with confidence.
- **Live captions:** keeps the last 2 seconds and checks twice a second. A word appears once it wins two checks in a row at ≥90%.
- The page lists all 263 signs it knows (searchable). Look up how to sign a word before testing it.
- **Sit close.** Your head, shoulders and both hands should fill the frame. Good light and a plain background help.
- Hand tracking (MediaPipe Holistic) runs in the browser; only the keypoints go to the local server, never the video.
- To test without a camera, choose a video file, or start the server with `--videos DIR` and open `/?video=<file name>`.

### Webcam page results (same 12 held-out INCLUDE videos fed in as files)

| Input | Correct |
|---|---|
| Videos shrunk to 640px wide | 9/12 |
| Same videos at 1280px | 11/12 (matches the Python test; the miss is "Good evening" read as "Good night") |

The 640px misses also happen in Python, so the problem is resolution, not the browser tracker: the signers stand far from the camera and their hands are only a few pixels wide. The page requests a 1280×720 webcam stream for this reason.

In a live-captions run on a "Good night" clip, the caption read "Pleased Goodnight": the correct sign plus one false word as the hands came up. Choose the 95% setting for fewer false words.

## Run the offline test

```bash
OPENHANDS_DIR=$PWD/OpenHands ./venv/bin/python eval_videos.py <videos_dir> ckpt ckpt/include_metadata/Train_Test_Split/train_include.csv
```

`<videos_dir>` holds folders named like `55. Thank you/` with `.MOV` clips inside.

## Results (9 held-out INCLUDE test videos)

| Model | Top-1 | Notes |
|---|---|---|
| **SL-GCN** | **8/9 (89%)** | The only miss was a "Good evening" predicted as "Good night" (a very similar sign) |
| LSTM | 3/9 (33%) | Not usable as-is |

- Inference: about 35 ms per window on a laptop CPU. Pose tracking is the slow part in Python (about 4 s per 2-second clip at model_complexity=2); in the browser it would run on the GPU.
- **Continuous signing:** three clips chained together (Good night → Thank you → Good evening) were recovered in the right order with a 48-frame sliding window (step 12). Showing a word only when it wins 2 windows in a row at ≥90% removes the noise at the joins.

## Not tested yet

- Videos from other sources (YouTube, news channels, webcams). These test videos come from the same recording setup as the training data, so real-world accuracy will be lower.
- Only 3 of the 263 signs have been checked.
