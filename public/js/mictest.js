// Stand-alone check of whether this phone lets the page use the microphone.
// Nothing is recorded or sent; only a level is drawn.
(() => {
  const $ = (id) => document.getElementById(id);
  const say = (id, text) => { $(id).textContent = text; };
  const yesNo = (v) => (v ? 'ja' : 'nej');

  say('secure', yesNo(window.isSecureContext));
  say('standalone', yesNo(navigator.standalone || matchMedia('(display-mode: standalone)').matches));

  let session = null; // { context, stream, frame }

  function stop() {
    if (!session) return;
    cancelAnimationFrame(session.frame);
    session.stream?.getTracks().forEach((t) => t.stop());
    session.context.close();
    session = null;
    $('level').style.width = '0';
    $('start').disabled = false;
    $('stop').disabled = true;
    say('audio', 'stoppad');
  }

  async function start() {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return say('audio', 'stöds inte');
    // Created and resumed inside the tap, before anything is awaited (iOS).
    const context = new Context();
    const mine = (session = { context });
    const state = () => { if (session === mine) say('audio', context.state === 'running' ? 'körs' : `körs inte (${context.state})`); };
    context.addEventListener('statechange', state);
    context.resume().then(state, state);
    state();
    $('start').disabled = true;
    $('stop').disabled = false;

    if (!navigator.mediaDevices?.getUserMedia) {
      // The context is left running so its state stays visible; Stoppa closes it.
      return say('result', 'inte tillgänglig (navigator.mediaDevices saknas)');
    }
    say('result', 'väntar på svar…');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      if (session !== mine) return stream.getTracks().forEach((t) => t.stop());
      mine.stream = stream;
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      const mute = context.createGain();
      mute.gain.value = 0;
      context.createMediaStreamSource(stream).connect(analyser);
      // Routed to the output, silently, so the graph is certain to be processed.
      analyser.connect(mute).connect(context.destination);
      say('result', 'fungerar');
      state();

      const samples = new Uint8Array(analyser.fftSize);
      const draw = () => {
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const s of samples) sum += ((s - 128) / 128) ** 2;
        const level = Math.min(100, Math.round(Math.sqrt(sum / samples.length) * 300));
        $('level').style.width = `${level}%`;
        $('level').parentElement.setAttribute('aria-valuenow', level);
        mine.frame = requestAnimationFrame(draw);
      };
      draw();
    } catch (e) {
      if (session !== mine) return;
      say('result', `fel: ${e.name}: ${e.message}`);
    }
  }

  $('start').addEventListener('click', start);
  $('stop').addEventListener('click', () => { stop(); say('result', 'stoppad'); });
})();
