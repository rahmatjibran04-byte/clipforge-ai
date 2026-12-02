/* ClipForge AI — upload + job polling (vanilla JS, no dependencies). */
const $ = (id) => document.getElementById(id);
const dropzone = $("dropzone");
const fileInput = $("file-input");

function fmtTime(s) {
  const m = Math.floor(s / 60), sec = Math.round(s % 60);
  return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

async function refreshRecent() {
  try {
    const r = await fetch("/api/jobs");
    const { jobs } = await r.json();
    const ul = $("recent-jobs");
    ul.innerHTML = jobs.length ? "" : "<li>No jobs yet.</li>";
    for (const j of jobs) {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = "#";
      a.textContent = `${j.id} — ${j.filename || "video"} — ${j.stage}`;
      a.onclick = (e) => { e.preventDefault(); watchJob(j.id); };
      li.appendChild(a);
      ul.appendChild(li);
    }
  } catch { /* ignore */ }
}

let pollTimer = null;
async function watchJob(jobId) {
  clearInterval(pollTimer);
  $("upload-card").classList.add("hidden");
  $("result-card").classList.add("hidden");
  $("job-card").classList.remove("hidden");
  $("job-error").classList.add("hidden");

  const stageEls = [...document.querySelectorAll("#stages li")];
  const order = stageEls.map((li) => li.dataset.stage);

  const tick = async () => {
    let job;
    try {
      const r = await fetch(`/api/job/${jobId}`);
      job = await r.json();
    } catch {
      $("job-label").textContent = "Could not reach the server…";
      return;
    }
    $("job-bar").style.width = `${Math.max(0, job.progress || 0)}%`;
    const stage = job.stage || "queued";
    $("job-label").textContent =
      stage === "done" ? "Done." :
      stage === "error" ? "Something went wrong." :
      stage === "queued" ? "Queued…" :
      document.querySelector(`#stages li[data-stage="${stage}"]`)?.textContent || stage;
    stageEls.forEach((li) => {
      const i = order.indexOf(li.dataset.stage);
      const cur = order.indexOf(stage);
      li.classList.toggle("done", stage === "done" || i < cur);
      li.classList.toggle("active", i === cur && stage !== "done" && stage !== "error");
    });
    if (stage === "error") {
      clearInterval(pollTimer);
      const el = $("job-error");
      el.textContent = job.error || "Pipeline failed.";
      el.classList.remove("hidden");
      return;
    }
    if (stage === "done") {
      clearInterval(pollTimer);
      showResult(jobId, job.result);
    }
  };
  await tick();
  pollTimer = setInterval(tick, 2000);
}

function showResult(jobId, result) {
  $("job-card").classList.add("hidden");
  $("result-card").classList.remove("hidden");
  $("result-video").src = `/jobs/${jobId}/short.mp4`;
  $("result-thumb").src = `/jobs/${jobId}/thumbnail.png`;
  $("dl-video").href = `/jobs/${jobId}/short.mp4`;
  $("dl-thumb").href = `/jobs/${jobId}/thumbnail.png`;
  const m = result?.moment || {};
  $("moment-info").innerHTML = `
    <dt>Moment</dt><dd>${fmtTime(m.start || 0)} – ${fmtTime(m.end || 0)} (${(m.duration || 0).toFixed(1)}s)</dd>
    <dt>Score</dt><dd>${m.score ?? "—"} / 1.00</dd>
    <dt>Headline</dt><dd>${m.headline || "—"}</dd>
    <dt>Top words</dt><dd>${(m.topWords || []).join(", ") || "—"}</dd>`;
  $("moment-text").textContent = m.text || "";
  refreshRecent();
}

function uploadFile(file) {
  if (!file) return;
  $("upload-progress").classList.remove("hidden");
  const xhr = new XMLHttpRequest();
  xhr.open("POST", "/api/upload");
  const fd = new FormData();
  fd.append("video", file);
  xhr.upload.onprogress = (e) => {
    if (!e.lengthComputable) return;
    const pct = Math.round((e.loaded / e.total) * 100);
    $("upload-bar").style.width = `${pct}%`;
    $("upload-label").textContent = `Uploading… ${pct}%`;
  };
  xhr.onload = () => {
    if (xhr.status === 200) {
      watchJob(JSON.parse(xhr.responseText).jobId);
    } else {
      $("upload-label").textContent = `Upload failed: ${xhr.responseText}`;
    }
  };
  xhr.onerror = () => { $("upload-label").textContent = "Upload failed (network error)."; };
  xhr.send(fd);
}

dropzone.addEventListener("click", (e) => { if (e.target === dropzone) fileInput.click(); });
dropzone.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.classList.add("drag"); });
dropzone.addEventListener("dragleave", () => dropzone.classList.remove("drag"));
dropzone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropzone.classList.remove("drag");
  uploadFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener("change", () => uploadFile(fileInput.files[0]));

refreshRecent();
