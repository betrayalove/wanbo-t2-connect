'use strict';

// Called directly from a click so the browser can show its own source picker.
async function captureDisplay(height, audio) {
  return navigator.mediaDevices.getDisplayMedia({
    video: {
      width: {ideal: height * 16 / 9, max: height * 16 / 9},
      height: {ideal: height, max: height},
      frameRate: {ideal: 30, max: 30}
    },
    audio: audio && {echoCancellation: false, noiseSuppression: false, autoGainControl: false},
    systemAudio: audio ? 'include' : 'exclude',
    selfBrowserSurface: 'exclude'
  });
}

async function offerDisplay(pc, stream, height) {
  const track = stream.getVideoTracks()[0];
  const audio = stream.getAudioTracks()[0];
  if ('contentHint' in track) track.contentHint = height === 720 ? 'motion' : 'detail';
  const tx = pc.addTransceiver(track, {
    direction: 'sendonly', streams: [stream],
    sendEncodings: [{maxBitrate: height === 720 ? 4500000 : 9500000, maxFramerate: 30}]
  });
  const params = tx.sender.getParameters();
  params.degradationPreference = height === 720 ? 'maintain-framerate' : 'maintain-resolution';
  try { await tx.sender.setParameters(params); } catch { /* optional browser hint */ }
  if (tx.setCodecPreferences && RTCRtpSender.getCapabilities) {
    const codecs = RTCRtpSender.getCapabilities('video').codecs;
    const rank = c => ({'video/h264': 0, 'video/vp8': 1}[c.mimeType.toLowerCase()] ?? 2);
    tx.setCodecPreferences([...codecs].sort((a, b) => rank(a) - rank(b)));
  }
  if (audio) pc.addTransceiver(audio, {direction: 'sendonly', streams: [stream]});
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  return offer.sdp;
}

function watchRate(pc, update) {
  let last;
  const timer = setInterval(async () => {
    if (pc.connectionState !== 'connected') return;
    const report = await pc.getStats();
    report.forEach(stat => {
      if (stat.type !== 'outbound-rtp' || stat.kind !== 'video' || !stat.frameHeight) return;
      const values = [stat.frameHeight + 'p', Math.round(stat.framesPerSecond || 0) + ' кадр/с'];
      if (last && stat.timestamp > last.timestamp) {
        const mbps = (stat.bytesSent - last.bytesSent) * .008 / (stat.timestamp - last.timestamp);
        values.push(mbps.toFixed(1) + ' Мбит/с');
      }
      last = stat;
      update(values.join(' · '));
    });
  }, 1500);
  return timer;
}
