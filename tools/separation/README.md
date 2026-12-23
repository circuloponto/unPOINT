# Local separation server for Object Study

Object Study can ask a local program to isolate a sound described in words. This folder holds that program.
Audio is sent only to `127.0.0.1` (your own computer).

## 1. Test the connection first (no model)

    python3 server.py --mock

Then in unPOINT: Instruments → Study · Object Study → "Isolate with a separator", press "check connection".
In mock mode the "target" is simply the time span you chose, so you can try the whole workflow.

## 2. SAM Audio (experimental)

SAM Audio is Meta's model for isolating a sound from a text description, a time span or both.
Its README asks for Python 3.11 or newer and recommends a CUDA GPU. Whether it runs well on a Mac has not been
measured: try the small model first.

    python3.11 -m venv .venv && source .venv/bin/activate
    git clone https://github.com/facebookresearch/sam-audio
    pip install ./sam-audio
    # the checkpoints are gated: request access at https://huggingface.co/facebook/sam-audio-small, then
    hf auth login
    export PYTORCH_ENABLE_MPS_FALLBACK=1        # lets Apple's GPU fall back to the CPU for unsupported operations
    python server.py --model facebook/sam-audio-small --device auto

`--device mps` forces Apple's GPU, `--device cpu` the processor (slow). Larger models: `sam-audio-base`, `sam-audio-large`.
Read the model's licence (the SAM License) before relying on it.

## Notes

* A separation takes as long as it takes; the app cannot interrupt a running one, but it stops waiting for it.
* The prompt works best as a short lowercase noun or verb phrase ("metallic scrape"), not a sentence.
* The result is an estimate. Always listen to the target and the residual before keeping it.
