'use strict';

const $ = id => document.getElementById(id);
const form = document.querySelector('form');
const video = document.querySelector('video');
const config = {iceServers: [], bundlePolicy: 'max-bundle'};
let port, host, control, channel, media, stream, pairing, heartbeat, stats, timeout, pending;
let active = false;
const text = (id, value) => { $(id).textContent = value; };

function localPanel(origin) {
  const match = /^http:\/\/(\d+)\.(\d+)\.(\d+)\.(\d+):8080$/.exec(origin);
  if (!match) return false;
  const parts = match.slice(1).map(Number);
  const [a, b] = parts;
  return parts.every(n => n <= 255) &&
    (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168));
}

function ready(message = '') {
  active = false;
  text('title', 'Подключение');
  text('label', host);
  text('hint', 'Введите шесть цифр с экрана проектора. Оставьте обе вкладки открытыми.');
  text('notice', message);
  text('status', 'Ожидание');
  $('status').className = '';
  $('pair').disabled = false;
  $('code').hidden = $('options').hidden = $('end').hidden = true;
  form.hidden = false;
  $('pin').focus();
}

// Accept one specific opener. All further signaling uses its private MessagePort.
// No address, secret or session description goes into a URL.
function attach(event) {
  if (!window.opener || event.source !== window.opener || !localPanel(event.origin) ||
      event.data !== 't2:hello:1.1' || port) return;
  const link = new MessageChannel();
  port = link.port1;
  host = new URL(event.origin).hostname;
  port.onmessage = ({data}) => {
    if (data?.id === pairing && pending) pending(data);
  };
  event.source.postMessage('t2:ready:1.1', event.origin, [link.port2]);
  window.removeEventListener('message', attach);
  ready();
}

if (window.top !== window || location.href !== 'https://betrayalove.github.io/wanbo-t2-connect/') {
  text('hint', 'Откройте показ заново с локальной страницы проектора.');
} else if (!navigator.mediaDevices?.getDisplayMedia || !window.RTCPeerConnection) {
  text('hint', 'Здесь показ экрана недоступен. Откройте адрес проектора в Chrome на компьютере. На телефоне можно использовать пульт.');
} else if (window.opener) {
  window.addEventListener('message', attach);
}

function send(op, extra = {}) {
  if (channel?.readyState === 'open') channel.send(JSON.stringify({op, ...extra}));
}

function stop(notify = true, message = '') {
  clearInterval(stats);
  const old = media;
  media = null;
  stream?.getTracks().forEach(t => t.stop());
  stream = video.srcObject = null;
  old?.close();
  if (notify && old) send('stop');
  video.hidden = $('stop').hidden = $('stats').hidden = true;
  document.querySelector('img').hidden = document.querySelector('.guide').hidden = false;
  $('options').hidden = !active;
  text('title', 'Показ экрана');
  text('hint', 'Выберите вкладку, окно или весь экран. Для видео включите звук вкладки.');
  text('notice', message);
}

function disconnect(message) {
  clearTimeout(timeout);
  clearInterval(heartbeat);
  pending?.({error: 'network'});
  pending = pairing = null;
  active = false;
  stop(false);
  const old = control;
  control = channel = null;
  old?.close();
  form.reset();
  ready(message);
}

async function verification(offer, answer) {
  function fingerprint(sdp) {
    const matches = [...sdp.matchAll(/^a=fingerprint:sha-256 ((?:[\da-f]{2}:){31}[\da-f]{2})\s*$/gim)];
    if (matches.length !== 1) throw new Error('Invalid peer');
    return matches[0][1].replaceAll(':', '').toUpperCase();
  }
  const material = 'T2 guest ' + fingerprint(offer) + fingerprint(answer);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
  const hex = Array.from(new Uint8Array(digest, 0, 6), n => n.toString(16).padStart(2, '0')).join('').toUpperCase();
  return hex.slice(0, 6) + ' · ' + hex.slice(6);
}

function checkReceiver(sdp) {
  const lines = sdp.split(/\r?\n/).filter(line => line.startsWith('a=candidate:'));
  if (!lines.length || !lines.every(line => {
    const fields = line.split(/\s+/);
    return fields[4] === host && fields[7] === 'host' && fields[2].toLowerCase() === 'udp';
  })) throw new Error('Unexpected receiver');
}

const errors = {
  busy: 'Проектор занят. Завершите предыдущий сеанс пультом.',
  pin: 'Проверьте код на экране проектора.',
  wait: 'Слишком много попыток. Повторите через 30 секунд.',
  network: 'Откройте показ заново с адреса проектора и проверьте доступ к локальной сети.'
};

form.onsubmit = async event => {
  event.preventDefault();
  if (!port || control) return;
  $('pair').disabled = true;
  text('notice', '');
  const pc = control = new RTCPeerConnection(config);
  const dc = channel = pc.createDataChannel('t2');
  dc.onclose = () => { if (control === pc) disconnect('Сеанс завершён.'); };
  dc.onmessage = event => {
    if (control !== pc) return;
    try { receive(JSON.parse(event.data)); } catch { disconnect('Ошибка соединения.'); }
  };
  timeout = setTimeout(() => disconnect(errors.network), 18000);
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (control !== pc) return;
    pairing = crypto.randomUUID();
    const reply = new Promise(resolve => { pending = resolve; });
    port.postMessage({id: pairing, pin: $('pin').value, sdp: offer.sdp});
    form.reset();
    const answer = await reply;
    if (control !== pc) return;
    pending = null;
    if (!answer.sdp) return disconnect(errors[answer.error] || errors.network);
    checkReceiver(answer.sdp);
    const code = await verification(offer.sdp, answer.sdp);
    if (control !== pc) return;
    form.hidden = true;
    text('title', 'Сверьте код');
    text('hint', 'На проекторе должно быть «Разрешить показ?». Сравните обе части кода и нажмите OK на пульте только при совпадении.');
    text('code', code);
    $('code').hidden = false;
    clearTimeout(timeout);
    timeout = setTimeout(() => disconnect('Время подтверждения истекло.'), 62000);
    await pc.setRemoteDescription({type: 'answer', sdp: answer.sdp});
    if (control === pc) heartbeat = setInterval(() => send('ping'), 3500);
  } catch { if (control === pc) disconnect(errors.network); }
};

function receive(data) {
  if (data.type === 'state') {
    if (data.guest !== true) return disconnect('Обновите T2 Connect на проекторе до версии 1.1.');
    clearTimeout(timeout);
    timeout = setTimeout(() => disconnect('Проектор не отвечает.'), 105000);
    if (!active) {
      active = true;
      $('code').hidden = true;
      $('end').hidden = false;
      text('status', 'Подключено');
      $('status').className = 'on';
      stop(false);
    }
    if (media && data.live) text('title', 'Идёт показ');
  }
  if (!active || !media) return;
  if (data.stopped !== undefined) return stop(false, data.stopped);
  if (data.answer) {
    checkReceiver(data.answer);
    const pc = media;
    pc.setRemoteDescription({type: 'answer', sdp: data.answer}).catch(() => {
      if (media === pc) stop(true, 'Не удалось принять поток.');
    });
  }
  if (data.playback) {
    const {height, fps, audio} = data.playback;
    if (height) text('screen', height + 'p · ' + Math.round(fps || 0) + ' кадр/с');
    if (audio != null) text('audio', audio.toLocaleString('ru'));
  }
}

$('share').onclick = async () => {
  if (!active || media) return;
  const session = control;
  const height = Number($('quality').value);
  const sound = $('sound').checked;
  $('share').disabled = true;
  try {
    const selected = await captureDisplay(height, sound);
    if (control !== session || !active) return selected.getTracks().forEach(t => t.stop());
    stream = video.srcObject = selected;
    const pc = media = new RTCPeerConnection(config);
    selected.getVideoTracks()[0].onended = () => { if (media === pc) stop(); };
    pc.onconnectionstatechange = () => {
      if (media === pc && pc.connectionState === 'failed') stop(true, 'Соединение прервано.');
    };
    $('stop').hidden = video.hidden = $('stats').hidden = false;
    $('options').hidden = document.querySelector('img').hidden = document.querySelector('.guide').hidden = true;
    text('title', 'Запуск…');
    text('out', '—'); text('audio', '—'); text('screen', '—');
    const hasAudio = selected.getAudioTracks().length > 0;
    text('hint', hasAudio ? 'Со звуком' : 'Без звука');
    text('notice', sound && !hasAudio ? 'Браузер не передал звук. Выберите вкладку и включите её аудио.' : '');
    const sdp = await offerDisplay(pc, selected, height);
    if (pc !== media) return;
    send('cast', {sdp});
    stats = watchRate(pc, value => { if (pc === media) text('out', value); });
  } catch (e) {
    if (session === control) stop(true, e.name === 'NotAllowedError' ? 'Показ отменён или доступ запрещён.' : 'Ошибка показа. Проверьте разрешения браузера.');
  } finally { $('share').disabled = false; }
};
$('stop').onclick = () => stop();
$('end').onclick = () => { send('disconnect'); disconnect('Сеанс завершён.'); };
window.addEventListener('pagehide', () => {
  if (control) { send('disconnect'); disconnect('Сеанс завершён.'); }
  port?.close();
});
