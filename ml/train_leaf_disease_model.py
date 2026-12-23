# AgriSense — Leaf Disease Classifier Training
# Field-augmented MobileNetV3-Small + CBAM, trained on PlantVillage,
# validated on PlantDoc (real field photos).
#
# HOW TO RUN THIS:
# 1. Go to https://colab.research.google.com, New Notebook.
# 2. Runtime -> Change runtime type -> T4 GPU (free tier).
# 3. Paste this whole file into one cell (or split at the "# ---" markers
#    into separate cells, your choice) and run it top to bottom.
# 4. It downloads PlantVillage + PlantDoc from Kaggle (you'll need a free
#    Kaggle account + API token — instructions in the cell that needs it),
#    trains, and saves two files at the end: model.tflite and
#    labels.txt. Download both and commit them to your GitHub repo.
#
# WHY THIS APPROACH (see chat for full discussion):
# - PlantVillage alone gets ~99% on its own lab-photo test set but drops to
#   ~30-40% on real field photos (Mohanty et al. 2016; Gui et al. 2021) —
#   this is a well-documented generalization gap, not a minor caveat.
# - PlantDoc (Singh et al. 2019) is a smaller dataset of the SAME disease
#   classes photographed in real field conditions — mixing it into
#   training/validation is what actually closes (some of) that gap,
#   instead of just reporting a misleadingly high lab-only number.
# - CBAM (Woo et al. 2018, "Convolutional Block Attention Module") is a
#   well-established, well-documented attention mechanism that multiple
#   published tomato-leaf-disease papers report improves accuracy by
#   ~1 percentage point on interclass precision/recall over a plain CNN —
#   modest, but consistent across studies, and cheap to add.
#
# HONEST LIMITS OF THIS SCRIPT:
# - PlantVillage/PlantDoc cover ~14-17 crop species — NOT cotton,
#   sugarcane, or wheat, three of AgriSense's four crop categories. This
#   model will only be meaningfully useful for the "Vegetables" category
#   (tomato/potato/pepper overlap). Cotton/sugarcane/wheat need a
#   different, harder-to-find dataset — see the chat discussion.
# - This script gets you A trained model, not necessarily one that hits
#   82.94% — that number is from a specific paper's specific setup
#   (different backbone details, different exact augmentation recipe, a
#   tomato-only 885-image test set) that I could not fully verify. Treat
#   it as a ballpark for what's achievable with this class of approach,
#   not a guarantee for this exact script.

# --- Cell 1: Install dependencies -----------------------------------------
!pip install -q torch torchvision kaggle tensorflow

# --- Cell 2: Kaggle API setup ------------------------------------------
# Get a free Kaggle account -> Account settings -> "Create New API Token"
# -> downloads kaggle.json. Upload it here when prompted.
import os
from google.colab import files

if not os.path.exists("/root/.kaggle/kaggle.json"):
    print("Upload your kaggle.json (Kaggle -> Account -> Create New API Token):")
    uploaded = files.upload()
    os.makedirs("/root/.kaggle", exist_ok=True)
    for fname in uploaded:
        os.rename(fname, "/root/.kaggle/kaggle.json")
    os.chmod("/root/.kaggle/kaggle.json", 0o600)

# --- Cell 3: Download datasets ------------------------------------------
!kaggle datasets download -d abdallahalidev/plantvillage-dataset -p /content/data/plantvillage --unzip
!kaggle datasets download -d nirmalsankalana/plantdoc-dataset -p /content/data/plantdoc --unzip

# --- Cell 4: Model definition (MobileNetV3-Small + CBAM) ------------------
import torch
import torch.nn as nn
import torchvision.models as models


class ChannelAttention(nn.Module):
    """CBAM's channel-attention sub-module (Woo et al. 2018)."""

    def __init__(self, channels, reduction=16):
        super().__init__()
        self.avg_pool = nn.AdaptiveAvgPool2d(1)
        self.max_pool = nn.AdaptiveMaxPool2d(1)
        self.mlp = nn.Sequential(
            nn.Conv2d(channels, channels // reduction, 1, bias=False),
            nn.ReLU(inplace=True),
            nn.Conv2d(channels // reduction, channels, 1, bias=False),
        )
        self.sigmoid = nn.Sigmoid()

    def forward(self, x):
        avg_out = self.mlp(self.avg_pool(x))
        max_out = self.mlp(self.max_pool(x))
        return x * self.sigmoid(avg_out + max_out)


class SpatialAttention(nn.Module):
    """CBAM's spatial-attention sub-module."""

    def __init__(self, kernel_size=7):
        super().__init__()
        self.conv = nn.Conv2d(2, 1, kernel_size, padding=kernel_size // 2, bias=False)
        self.sigmoid = nn.Sigmoid()

    def forward(self, x):
        avg_out = torch.mean(x, dim=1, keepdim=True)
        max_out, _ = torch.max(x, dim=1, keepdim=True)
        attn = self.sigmoid(self.conv(torch.cat([avg_out, max_out], dim=1)))
        return x * attn


class CBAM(nn.Module):
    def __init__(self, channels):
        super().__init__()
        self.channel_attn = ChannelAttention(channels)
        self.spatial_attn = SpatialAttention()

    def forward(self, x):
        return self.spatial_attn(self.channel_attn(x))


def build_model(num_classes):
    # ImageNet-pretrained backbone — transfer learning, not training from
    # scratch, which matters a lot given how small PlantVillage+PlantDoc
    # combined is relative to ImageNet.
    backbone = models.mobilenet_v3_small(weights=models.MobileNet_V3_Small_Weights.IMAGENET1K_V1)
    # Insert CBAM right before the final pooling/classifier, operating on
    # the backbone's last conv feature maps (576 channels for MobileNetV3-Small).
    backbone.features.add_module("cbam", CBAM(576))
    backbone.classifier[3] = nn.Linear(backbone.classifier[3].in_features, num_classes)
    return backbone


# --- Cell 5: Data loading — PlantVillage for training, PlantDoc for real-world validation ---
from torchvision import transforms
from torch.utils.data import DataLoader, ConcatDataset
from torchvision.datasets import ImageFolder

# Field-conditioned augmentation — the actual fix for the lab-to-field gap,
# not just cosmetic. Simulates the variation a real farmer's phone photo
# has that a lab photo doesn't: uneven lighting, background clutter,
# off-angle shots, partial blur.
train_transform = transforms.Compose([
    transforms.RandomResizedCrop(224, scale=(0.6, 1.0)),
    transforms.RandomHorizontalFlip(),
    transforms.RandomRotation(25),
    transforms.ColorJitter(brightness=0.4, contrast=0.4, saturation=0.4, hue=0.05),
    transforms.GaussianBlur(kernel_size=3, sigma=(0.1, 2.0)),
    transforms.RandomErasing(p=0.3, scale=(0.02, 0.15)),  # simulates background clutter/occlusion
    transforms.ToTensor(),
    transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
])

eval_transform = transforms.Compose([
    transforms.Resize((224, 224)),
    transforms.ToTensor(),
    transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
])

plantvillage_dir = "/content/data/plantvillage"  # adjust to the actual unzipped folder name
plantdoc_train_dir = "/content/data/plantdoc/train"
plantdoc_test_dir = "/content/data/plantdoc/test"

pv_dataset = ImageFolder(plantvillage_dir, transform=train_transform)
# Mixing a slice of real field images (PlantDoc's own train split) into
# TRAINING too, not just validation — this is what actually teaches the
# model what field conditions look like, rather than only grading on it.
pd_train_dataset = ImageFolder(plantdoc_train_dir, transform=train_transform)
train_dataset = ConcatDataset([pv_dataset, pd_train_dataset])

# The real test: PlantDoc's held-out test split, never seen during training.
test_dataset = ImageFolder(plantdoc_test_dir, transform=eval_transform)

train_loader = DataLoader(train_dataset, batch_size=32, shuffle=True, num_workers=2)
test_loader = DataLoader(test_dataset, batch_size=32, shuffle=False, num_workers=2)

num_classes = len(pv_dataset.classes)
print(f"Training on {len(train_dataset)} images, {num_classes} classes")
print(f"Real-field test set: {len(test_dataset)} images")

# --- Cell 6: Training loop -----------------------------------------------
device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
model = build_model(num_classes).to(device)
optimizer = torch.optim.AdamW(model.parameters(), lr=3e-4, weight_decay=1e-4)
scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=15)
criterion = nn.CrossEntropyLoss(label_smoothing=0.1)

EPOCHS = 15  # a reasonable starting point on a free Colab GPU — expect ~1-2 hrs total

for epoch in range(EPOCHS):
    model.train()
    running_loss, correct, total = 0.0, 0, 0
    for images, labels in train_loader:
        images, labels = images.to(device), labels.to(device)
        optimizer.zero_grad()
        outputs = model(images)
        loss = criterion(outputs, labels)
        loss.backward()
        optimizer.step()
        running_loss += loss.item() * images.size(0)
        correct += (outputs.argmax(1) == labels).sum().item()
        total += labels.size(0)
    scheduler.step()
    print(f"Epoch {epoch+1}/{EPOCHS} — loss: {running_loss/total:.4f}, train acc: {correct/total:.4f}")

# --- Cell 7: Evaluate on REAL field photos (the number that actually matters) ---
model.eval()
correct, total = 0, 0
with torch.no_grad():
    for images, labels in test_loader:
        images, labels = images.to(device), labels.to(device)
        outputs = model(images)
        correct += (outputs.argmax(1) == labels).sum().item()
        total += labels.size(0)

field_accuracy = correct / total
print(f"\nREAL FIELD-PHOTO TEST ACCURACY: {field_accuracy:.4f}")
print("(This is the number that matters for a farmer's actual phone photo —")
print(" not the training accuracy above, which is on easier lab-style images.)")

# --- Cell 8: Export to TFLite for the AgriSense app -----------------------
# PyTorch -> ONNX -> TensorFlow -> TFLite is the standard path.
!pip install -q onnx onnx-tf

torch.onnx.export(
    model, torch.randn(1, 3, 224, 224).to(device), "/content/model.onnx",
    input_names=["input"], output_names=["output"], opset_version=13,
)

import onnx
from onnx_tf.backend import prepare

onnx_model = onnx.load("/content/model.onnx")
tf_rep = prepare(onnx_model)
tf_rep.export_graph("/content/saved_model")

import tensorflow as tf

converter = tf.lite.TFLiteConverter.from_saved_model("/content/saved_model")
converter.optimizations = [tf.lite.Optimize.DEFAULT]  # quantizes for a smaller/faster mobile file
tflite_model = converter.convert()

with open("/content/model.tflite", "wb") as f:
    f.write(tflite_model)

with open("/content/labels.txt", "w") as f:
    f.write("\n".join(pv_dataset.classes))

print("\nDone. Download model.tflite and labels.txt from the Colab file")
print("browser (left sidebar) and commit them to your GitHub repo.")

files.download("/content/model.tflite")
files.download("/content/labels.txt")
