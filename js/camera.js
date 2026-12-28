// 開啟鏡頭，並把瀏覽器的錯誤轉成看得懂的說明。

export class CameraError extends Error {
  constructor(kind, cause) { super(kind); this.kind = kind; this.cause = cause; }
}

export async function openCamera(video) {
  if (!window.isSecureContext) throw new CameraError('insecure');
  if (!navigator.mediaDevices?.getUserMedia) throw new CameraError('unsupported');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    });
  } catch (e) {
    const kind = {
      NotAllowedError: 'denied', SecurityError: 'denied',
      NotFoundError: 'missing', OverconstrainedError: 'missing',
      NotReadableError: 'busy', AbortError: 'busy',
    }[e.name] ?? 'camera';
    throw new CameraError(kind, e);
  }
  try {
    video.srcObject = stream;
    await video.play();
    await waitForSize(video);
  } catch (e) {
    closeCamera(video, stream);
    throw new CameraError('camera', e);
  }
  return stream;
}

function waitForSize(video) {
  if (video.videoWidth) return Promise.resolve();
  return new Promise((ok, no) => {
    const timer = setTimeout(() => no(new Error('鏡頭沒有畫面')), 8000);
    const check = () => {
      if (!video.videoWidth) return;
      clearTimeout(timer);
      video.removeEventListener('resize', check);
      video.removeEventListener('loadeddata', check);
      ok();
    };
    video.addEventListener('resize', check);
    video.addEventListener('loadeddata', check);
  });
}

export function closeCamera(video, stream = video.srcObject) {
  stream?.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
}
