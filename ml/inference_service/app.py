"""
AgriSense — leaf disease inference service.

A small, separately-deployed Python service (not part of the main Node
backend) that loads the trained TFLite model once at startup and serves
predictions over HTTP. Kept separate from server.mjs because Node has no
good native TFLite support — this is the one piece of AgriSense that
genuinely needs a Python runtime, so it gets its own minimal service
rather than forcing the whole backend onto Python.

Uses ai-edge-litert (Google's official successor to the deprecated
tflite-runtime package) instead of full TensorFlow — ~58MB installed vs
~1.9GB, which matters a lot on a free-tier host.
"""

import base64
import io
import os

import numpy as np
from ai_edge_litert.interpreter import Interpreter
from flask import Flask, jsonify, request
from flask_cors import CORS
from PIL import Image

app = Flask(__name__)
# Same allow-list pattern as server.mjs's FRONTEND_ORIGIN — this service
# is called directly by the Node backend (server-to-server), not by the
# browser, so CORS here is a secondary safety net, not the primary guard.
CORS(app, origins=os.environ.get("FRONTEND_ORIGIN", "").split(","))

MODEL_PATH = os.path.join(os.path.dirname(__file__), "model.tflite")
LABELS_PATH = os.path.join(os.path.dirname(__file__), "labels.txt")

# Loaded once at process startup, not per-request — this is the whole
# point of a long-running service instead of a cold-start-per-call setup.
interpreter = Interpreter(model_path=MODEL_PATH)
interpreter.allocate_tensors()
INPUT_DETAILS = interpreter.get_input_details()[0]
OUTPUT_DETAILS = interpreter.get_output_details()[0]

with open(LABELS_PATH) as f:
    LABELS = [line.strip() for line in f if line.strip()]

# ImageNet normalization — must match the training script's
# transforms.Normalize exactly, or predictions are silently wrong (the
# model still returns *a* number, it's just meaningless).
IMAGENET_MEAN = np.array([0.485, 0.456, 0.406])
IMAGENET_STD = np.array([0.229, 0.224, 0.225])


def preprocess(image_bytes):
    img = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    img = img.resize((224, 224))
    arr = np.array(img).astype(np.float32) / 255.0
    arr = (arr - IMAGENET_MEAN) / IMAGENET_STD
    return np.expand_dims(arr, axis=0).astype(np.float32)


def predict(image_bytes):
    arr = preprocess(image_bytes)
    interpreter.set_tensor(INPUT_DETAILS["index"], arr)
    interpreter.invoke()
    logits = interpreter.get_tensor(OUTPUT_DETAILS["index"])[0]
    exp = np.exp(logits - np.max(logits))
    probs = exp / exp.sum()
    top5_idx = np.argsort(probs)[::-1][:5]
    return [{"label": LABELS[i], "confidence": round(float(probs[i]), 4)} for i in top5_idx]


@app.route("/health", methods=["GET"])
def health():
    return jsonify({"ok": True, "classes": len(LABELS)})


@app.route("/predict", methods=["POST"])
def predict_route():
    body = request.get_json(silent=True) or {}
    image_b64 = body.get("imageData", "")
    if not image_b64.startswith("data:image/"):
        return jsonify({"error": "imageData must be a data:image/... URL"}), 400
    try:
        header, encoded = image_b64.split(",", 1)
        image_bytes = base64.b64decode(encoded)
    except Exception:
        return jsonify({"error": "Couldn't decode image data"}), 400

    if len(image_bytes) > 4_000_000:
        return jsonify({"error": "Image too large (max 4MB)"}), 413

    try:
        predictions = predict(image_bytes)
    except Exception as err:
        # A malformed/corrupt image, not a server bug — 400, not 500.
        return jsonify({"error": f"Couldn't process image: {err}"}), 400

    return jsonify({"predictions": predictions})


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5300))
    app.run(host="0.0.0.0", port=port)
