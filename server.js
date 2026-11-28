const express = require("express");
const multer = require("multer");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3000;
const uploadDir = path.join(__dirname, "uploads");
const outputDir = path.join(__dirname, "outputs");

fs.mkdirSync(uploadDir, { recursive: true });
fs.mkdirSync(outputDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    cb(null, Date.now() + "-" + file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_"));
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 1024 * 1024 * 1024 }
});

const jobs = {};

app.get("/", (req, res) => {
  res.json({
    status: "online",
    service: "Tiles Hop Render Server"
  });
});

app.post(
  "/upload",
  upload.fields([
    { name: "gameplay", maxCount: 1 },
    { name: "images", maxCount: 4 },
    { name: "clips", maxCount: 4 }
  ]),
  (req, res) => {
    const files = req.files || {};

    if (
      !files.gameplay ||
      !files.images ||
      files.images.length !== 4 ||
      !files.clips ||
      files.clips.length !== 4
    ) {
      return res.status(400).json({
        error: "Upload 1 gameplay video, 4 images and 4 clips."
      });
    }

    const jobId = Date.now().toString();

    jobs[jobId] = {
      status: "uploaded",
      progress: 0,
      files: {
        gameplay: files.gameplay[0].path,
        images: files.images.map(f => f.path),
        clips: files.clips.map(f => f.path)
      }
    };

    res.json({
      jobId,
      status: "uploaded",
      message: "Files uploaded successfully."
    });
  }
);

app.post("/render/:jobId", (req, res) => {
  const jobId = req.params.jobId;
  const job = jobs[jobId];

  if (!job) {
    return res.status(404).json({ error: "Job not found." });
  }

  if (job.status === "rendering") {
    return res.json({ message: "Already rendering.", jobId });
  }

  const outputFile = path.join(outputDir, jobId + ".mp4");

  job.status = "rendering";
  job.progress = 0;

  const inputFiles = [
    job.files.gameplay,
    ...job.files.clips
  ];

  const args = [];

  inputFiles.forEach(file => {
    args.push("-i", file);
  });

  const filter = `
    [0:v]scale=1080:1920:force_original_aspect_ratio=increase,
    crop=1080:1920,setsar=1[bg];

    [1:v]scale=540:960:force_original_aspect_ratio=increase,
    crop=540:960,setsar=1[v1];

    [2:v]scale=540:960:force_original_aspect_ratio=increase,
    crop=540:960,setsar=1[v2];

    [3:v]scale=540:960:force_original_aspect_ratio=increase,
    crop=540:960,setsar=1[v3];

    [4:v]scale=540:960:force_original_aspect_ratio=increase,
    crop=540:960,setsar=1[v4];

    [bg][v1]overlay=0:0[tmp1];
    [tmp1][v2]overlay=540:0[tmp2];
    [tmp2][v3]overlay=0:960[tmp3];
    [tmp3][v4]overlay=540:960[out]
  `.replace(/\s+/g, "");

  args.push(
    "-filter_complex", filter,
    "-map", "[out]",
    "-map", "0:a?",
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "23",
    "-pix_fmt", "yuv420p",
    "-c:a", "aac",
    "-b:a", "192k",
    "-movflags", "+faststart",
    "-y", outputFile
  );

  const ffmpeg = spawn("ffmpeg", args);

  job.process = ffmpeg;

  ffmpeg.stderr.on("data", data => {
    const text = data.toString();
    const match = text.match(/time=(\d+):(\d+):(\d+\.\d+)/);

    if (match) {
      job.progress = 50;
    }
  });

  ffmpeg.on("close", code => {
    if (code === 0) {
      job.status = "completed";
      job.progress = 100;
      job.output = outputFile;
    } else {
      job.status = "failed";
      job.error = "FFmpeg rendering failed.";
    }

    delete job.process;
  });

  ffmpeg.on("error", err => {
    job.status = "failed";
    job.error = err.message;
    delete job.process;
  });

  res.json({
    jobId,
    status: "rendering",
    message: "Rendering started."
  });
});

app.get("/status/:jobId", (req, res) => {
  const job = jobs[req.params.jobId];

  if (!job) {
    return res.status(404).json({ error: "Job not found." });
  }

  res.json({
    jobId: req.params.jobId,
    status: job.status,
    progress: job.progress,
    error: job.error || null
  });
});

app.get("/download/:jobId", (req, res) => {
  const job = jobs[req.params.jobId];

  if (!job || job.status !== "completed") {
    return res.status(404).json({
      error: "Video is not ready."
    });
  }

  res.download(job.output, "tiles-hop-video.mp4");
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("Tiles Hop Render Server running on port " + PORT);
});
