// Persian greeting and speaking with mouth animation based on utterance progress
const App = (() => {
  let mouthPath, levelBar, statusEl;
  let audioContext, analyser, sourceNode, dataArray;
  let synth;
  let animationId = null;
  let debugEl;

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text || '';
  }

  function logDebug(msg) {
    try {
      if (!debugEl) debugEl = document.getElementById('debug');
      if (debugEl) {
        const time = new Date().toLocaleTimeString();
        debugEl.textContent += `\n[${time}] ${msg}`;
        debugEl.scrollTop = debugEl.scrollHeight;
      }
    } catch {}
    try { console.log('[AVATAR]', msg); } catch {}
  }

  function ensureAudioAnalyser() {
    if (!audioContext) {
      audioContext = new (window.AudioContext || window.webkitAudioContext)();
      analyser = audioContext.createAnalyser();
      analyser.fftSize = 2048;
      const bufferLength = analyser.frequencyBinCount;
      dataArray = new Uint8Array(bufferLength);
      // Worklet for TTS is not exposed; we fake dynamics using progress callbacks + microphone optional
    }
  }

  function mouthOpen(amount) {
    // amount: 0..1 -> quadratic curve depth
    const depth = 15 + amount * 25; // 15..40
    const d = `M70 135 Q100 ${135 + depth} 130 135`;
    mouthPath.setAttribute('d', d);
    levelBar.style.height = `${Math.round(amount * 100)}%`;
  }

  function cancelAnimation() {
    if (animationId) {
      cancelAnimationFrame(animationId);
      animationId = null;
    }
  }

  function animateMouthDuringSpeech(utterance) {
    // We estimate phoneme energy using char-by-char timing
    const text = utterance.text.replace(/\s+/g, ' ').trim();
    let idx = 0;
    let started = false;

    function step() {
      if (!started) {
        mouthOpen(0.05);
      }
      // Create a pseudo energy profile using current char category
      const ch = text[idx] || ' ';
      const vowels = 'اآایویَُِ';
      const isVowel = vowels.includes(ch);
      const isPause = ' ,،.؟!?'.includes(ch);

      let target = 0.15;
      if (isPause) target = 0.05;
      else if (isVowel) target = 0.9;
      else target = 0.55;

      // Smooth easing
      const current = parseFloat(levelBar.style.height || '0') / 100;
      const next = current + (target - current) * 0.45;
      mouthOpen(next);

      animationId = requestAnimationFrame(step);
    }

    utterance.addEventListener('start', () => {
      started = true;
      step();
    });

    utterance.addEventListener('boundary', (e) => {
      if (e.name === 'word' || e.charLength > 0) {
        idx = Math.min(idx + Math.max(1, e.charLength || 1), utterance.text.length - 1);
      }
    });

    utterance.addEventListener('end', () => {
      cancelAnimation();
      mouthOpen(0.05);
    });
  }

  function speak(text, lang = 'fa-IR') {
    if (!text) return;
    try { synth.resume(); } catch {}
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = 0.97;
    u.pitch = 1;
    u.volume = 1;

    // Select Persian-compatible voice if available
    const pickVoice = () => {
      const voices = synth.getVoices();
      const fa = voices.find(v => v.lang?.toLowerCase().startsWith('fa'))
        || voices.find(v => v.lang?.toLowerCase().includes('ar'))
        || voices.find(v => v.lang?.toLowerCase().startsWith('en'));
      if (fa) u.voice = fa;
    };
    pickVoice();
    if (!u.voice) {
      window.speechSynthesis.onvoiceschanged = () => pickVoice();
    }

    // basic animation
    animateMouthDuringSpeech(u);
    synth.speak(u);
    logDebug('Spoke via WebSpeech TTS');
    return u;
  }

  async function speakAzure(text) {
    if (!window.SpeechSDK) return null;
    try {
      const cfg = await (await fetch('/api/speech/token')).json();
      if (!cfg || !cfg.key || !cfg.region) return null;
      const sdk = window.SpeechSDK;
      const speechConfig = sdk.SpeechConfig.fromSubscription(cfg.key, cfg.region);
      speechConfig.speechSynthesisLanguage = 'fa-IR';
      // Try a Neural Persian voice if available
      speechConfig.speechSynthesisVoiceName = 'fa-IR-DilaraNeural';
      const audioConfig = sdk.AudioConfig.fromDefaultSpeakerOutput();
      const synthesizer = new sdk.SpeechSynthesizer(speechConfig, audioConfig);
      return new Promise((resolve) => {
        synthesizer.speakTextAsync(text, r => {
          synthesizer.close();
          logDebug('Spoke via Azure TTS');
          resolve(true);
        }, e => {
          logDebug('Azure TTS error: ' + (e && e.errorDetails));
          synthesizer.close();
          resolve(false);
        });
      });
    } catch (e) {
      logDebug('Azure TTS exception');
      return null;
    }
  }

  async function fetchUserByName(name) {
    const res = await fetch(`/api/users/${encodeURIComponent(name)}`);
    if (!res.ok) throw new Error('Not found');
    return await res.json();
  }

  function bindUI() {
    // No buttons: hands-free flow handled in init()
  }

  function init() {
    mouthPath = document.getElementById('mouth');
    levelBar = document.getElementById('levelBar');
    statusEl = document.getElementById('status');
    synth = window.speechSynthesis;
    ensureAudioAnalyser();
    mouthOpen(0.05);
    bindUI();
    const input = document.getElementById('nameInput');

    // Gate: require one user click to satisfy autoplay policies
    const gate = document.getElementById('gate');
    const startFlow = () => {
      gate && (gate.style.display = 'none');
      navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      .then(async (stream) => {
        try {
          if (sourceNode) { try { sourceNode.disconnect(); } catch {} }
          sourceNode = (audioContext || new (window.AudioContext || window.webkitAudioContext)()).createMediaStreamSource(stream);
          if (!analyser) ensureAudioAnalyser();
          sourceNode.connect(analyser);
          // Resume context and play short beep to unlock
          try {
            await (audioContext?.resume?.() || Promise.resolve());
            const o = audioContext.createOscillator();
            const g = audioContext.createGain();
            o.type = 'sine'; o.frequency.value = 880; g.gain.value = 0.0001; // inaudible tap
            o.connect(g).connect(audioContext.destination);
            o.start(); o.stop(audioContext.currentTime + 0.05);
          } catch {}
          // Start lipsync loop
          const buffer = new Uint8Array(analyser.fftSize);
          cancelAnimation();
          (function loop() {
            analyser.getByteTimeDomainData(buffer);
            let sum = 0;
            for (let i = 0; i < buffer.length; i++) { const v = (buffer[i] - 128) / 128; sum += v * v; }
            const rms = Math.sqrt(sum / buffer.length);
            const amount = Math.min(1, Math.max(0, (rms - 0.02) * 8));
            mouthOpen(amount);
            animationId = requestAnimationFrame(loop);
          })();
          // Wait for voices then greet, then start SR
          await waitForVoices();
          // Prefer Azure TTS; fallback to WebSpeech. After greeting, start recognition.
          const azureOk = await speakAzure('سلام! خوش آمدید. اسم شما چیه؟');
          if (!azureOk) {
            const u = speak('سلام! خوش آمدید. اسم شما چیه؟');
            if (u) u.onend = () => beginRecognition(); else beginRecognition();
          } else {
            beginRecognition();
          }

          function beginRecognition() {
            setStatus('در حال گوش دادن... لطفاً نام خود را بفرمایید.');
            startSpeechRecognition(async (transcript) => {
              input.value = transcript;
              const name = extractNameFa(transcript) || transcript.trim();
              if (!name || name.length < 2) return;
              try {
                setStatus('در حال دریافت اطلاعات...');
                const uinfo = await fetchUserByName(name);
                setStatus('');
                const phrase = `${uinfo.fullName || uinfo.name} ${uinfo.age} ساله از ${uinfo.city}. ${uinfo.bio}`;
                const ok = await speakAzure(`سلام ${uinfo.fullName || uinfo.name}! ${phrase}`);
                if (!ok) speak(`سلام ${uinfo.fullName || uinfo.name}! ${phrase}`);
              } catch {
                setStatus('کاربر پیدا نشد. دوباره نام خود را بفرمایید.');
                speak('متاسفم، کاربری با این نام پیدا نشد. لطفاً دوباره نام خود را بفرمایید.');
              }
            }, () => {
              setStatus('تشخیص گفتار در دسترس نیست.');
            });
          }
        } catch (e) {
          setStatus('خطا در شروع میکروفون.');
          logDebug('Mic start error');
        }
      })
      .catch(() => setStatus('اجازه میکروفون رد شد.'));
    };

    if (gate) {
      const once = () => { document.removeEventListener('click', once); startFlow(); };
      document.addEventListener('click', once, { once: true });
    } else {
      startFlow();
    }
  }

  // Microphone lipsync using Web Audio API
  async function startMicrophoneLipsync() {
    ensureAudioAnalyser();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    if (sourceNode) {
      try { sourceNode.disconnect(); } catch {}
    }
    sourceNode = audioContext.createMediaStreamSource(stream);
    sourceNode.connect(analyser);
    const buffer = new Uint8Array(analyser.fftSize);

    function loop() {
      analyser.getByteTimeDomainData(buffer);
      // Compute normalized amplitude
      let sum = 0;
      for (let i = 0; i < buffer.length; i++) {
        const v = (buffer[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / buffer.length);
      const amount = Math.min(1, Math.max(0, (rms - 0.02) * 8));
      mouthOpen(amount);
      animationId = requestAnimationFrame(loop);
    }
    cancelAnimation();
    loop();
  }

  // Basic Web Speech API recognition (browser dependent)
  function startSpeechRecognition(onResult, onError) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) {
      const rec = new SR();
      rec.lang = 'fa-IR';
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.onresult = (e) => {
        const last = e.results[e.results.length - 1];
        const txt = last[0].transcript.trim();
        onResult && onResult(txt);
      };
      rec.onerror = (e) => onError && onError(e.error || e);
      rec.onend = () => {};
      rec.start();
      return rec;
    }
    // Fallback: Azure Speech SDK
    if (window.SpeechSDK) {
      fetch('/api/speech/token').then(r => r.json()).then(cfg => {
        if (!cfg || !cfg.key || !cfg.region) { onError && onError('config'); return; }
        const sdk = window.SpeechSDK;
        const speechConfig = sdk.SpeechConfig.fromSubscription(cfg.key, cfg.region);
        speechConfig.speechRecognitionLanguage = 'fa-IR';
        const audioConfig = sdk.AudioConfig.fromDefaultMicrophoneInput();
        const recognizer = new sdk.SpeechRecognizer(speechConfig, audioConfig);
        recognizer.recognizing = (s, e) => { if (e.result && e.result.text) onResult && onResult(e.result.text); };
        recognizer.recognized = (s, e) => { if (e.result && e.result.text) onResult && onResult(e.result.text); };
        recognizer.canceled = (s, e) => { onError && onError(e.errorDetails || 'canceled'); recognizer.close(); };
        recognizer.sessionStopped = () => recognizer.close();
        recognizer.startContinuousRecognitionAsync();
      }).catch(() => onError && onError('token'));
      return null;
    }
    onError && onError(new Error('no SR and no Azure SDK'));
    return null;
  }

  // Naive Persian name extractor: looks for phrases like "اسم من X است" or returns last token
  function extractNameFa(text) {
    if (!text) return '';
    const t = text.replace(/[\u200c\s]+/g, ' ').trim();
    const m1 = t.match(/(?:اسم من|نام من)\s+([^\s]+)(?:\s+است)?/i);
    if (m1 && m1[1]) return m1[1];
    const tokens = t.split(' ').filter(Boolean);
    return tokens[tokens.length - 1] || '';
  }

  // Wait for voices to be loaded in the browser
  function waitForVoices(timeoutMs = 2000) {
    return new Promise((resolve) => {
      const ready = () => {
        const v = synth.getVoices();
        if (v && v.length) resolve();
      };
      const t = setTimeout(() => resolve(), timeoutMs);
      if (synth.getVoices().length) { clearTimeout(t); resolve(); return; }
      const handler = () => { clearTimeout(t); synth.onvoiceschanged = null; resolve(); };
      synth.onvoiceschanged = handler;
      // also poke voices
      try { synth.getVoices(); } catch {}
    });
  }

  return { init };
})();

window.App = App;


