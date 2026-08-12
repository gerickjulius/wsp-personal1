/**
 * music-player.js
 * ================
 * Full Song Player menggunakan YouTube IFrame API sebagai audio engine.
 * - Input: URL Spotify, URL YouTube, atau nama lagu bebas
 * - Backend: server.py /api/search endpoint
 * - Audio: YouTube IFrame API (full song, gratis, tanpa login)
 */

(function () {
  'use strict';

  // ── Konstanta ───────────────────────────────────────────────────────────────
  const API_BASE = (function () {
    const proto = window.location.protocol;
    const host  = window.location.host;
    if (proto === 'file:' || !host) return 'http://localhost:3000';
    return '';
  })();

  // State pemain
  let ytPlayer       = null;        // YouTube IFrame Player instance
  let ytReady        = false;       // API siap?
  let isPlaying      = false;
  let isMuted        = false;
  let volume         = 80;          // 0–100
  let isRepeat       = false;
  let isShuffle      = false;
  let progressTimer  = null;
  let seekDragging   = false;
  let queue          = [];          // [{videoId, title, artist, thumbnail, source, spotifyUrl}]
  let currentIdx     = -1;
  let pendingVideoId = null;        // tunggu player siap

  // ── Elemen DOM ──────────────────────────────────────────────────────────────
  const $ = (id) => document.getElementById(id);

  const elSearch       = $('searchInput');
  const elClear        = $('searchClear');
  const elSearchBtn    = $('searchBtn');
  const elSearchForm   = $('searchForm');
  const elStatus       = $('statusBar');
  const elStatusText   = $('statusText');
  const elError        = $('errorBar');
  const elErrorText    = $('errorText');
  const elErrorDismiss = $('errorDismiss');
  const elPlayer       = $('playerSection');
  const elEmpty        = $('emptyState');
  const elQueue        = $('queueSection');
  const elQueueList    = $('queueList');

  // Player card
  const elAlbumArt     = $('albumArt');
  const elWaveform     = $('waveform');
  const elOverlay      = document.querySelector('.album-art-overlay');
  const elTitle        = $('trackTitle');
  const elArtist       = $('trackArtist');
  const elBadge        = $('sourceBadge');
  const elTrackLinks   = $('trackLinks');

  // Controls
  const elProgressWrap = $('progressBarWrap');
  const elProgressFill = $('progressFill');
  const elProgressThumb = $('progressThumb');
  const elTimeElapsed  = $('timeElapsed');
  const elTimeDuration = $('timeDuration');
  const elBtnPlay      = $('btnPlayPause');
  const elBtnPrev      = $('btnPrev');
  const elBtnNext      = $('btnNext');
  const elBtnShuffle   = $('btnShuffle');
  const elBtnRepeat    = $('btnRepeat');
  const elBtnMute      = $('btnMute');
  const elVolWrap      = $('volumeWrap');
  const elVolFill      = $('volumeFill');
  const elVolLabel     = $('volLabel');
  const elOpenYt       = $('openYtLink');
  const elOpenSpotify  = $('openSpotifyLink');
  const elSidebarToggle = $('sidebarToggle');
  const elSidebar      = document.querySelector('.sidebar');

  // ── YouTube IFrame API ────────────────────────────────────────────────────
  // Callback global yang dipanggil YouTube setelah API siap
  window.onYouTubeIframeAPIReady = function () {
    ytReady = true;
    // Gunakan origin yang valid. file:// menghasilkan null sehingga YouTube
    // menolak embed dan durasi selalu 0:00. Fallback ke localhost.
    const safeOrigin = (window.location.origin && window.location.origin !== 'null')
      ? window.location.origin
      : 'http://localhost:3000';

    ytPlayer = new YT.Player('ytPlayer', {
      height: '1',
      width: '1',
      playerVars: {
        autoplay:       0,
        controls:       0,
        disablekb:      1,
        enablejsapi:    1,
        fs:             0,
        iv_load_policy: 3,
        modestbranding: 1,
        rel:            0,
        showinfo:       0,
        origin:         safeOrigin,
      },
      events: {
        onReady:       onPlayerReady,
        onStateChange: onPlayerStateChange,
        onError:       onPlayerError,
      },
    });
  };

  function onPlayerReady(event) {
    ytPlayer.setVolume(volume);
    if (pendingVideoId) {
      loadVideo(pendingVideoId);
      pendingVideoId = null;
    }
  }

  function onPlayerStateChange(event) {
    const state = event.data;
    // YT.PlayerState: UNSTARTED=-1, ENDED=0, PLAYING=1, PAUSED=2, BUFFERING=3, CUED=5
    if (state === YT.PlayerState.PLAYING) {
      isPlaying = true;
      setPlayIcon(true);
      startProgressTimer();
      elWaveform.classList.remove('paused');
      elOverlay.classList.add('visible');
      elAlbumArt.classList.add('playing');
      updateProgress(); // Update durasi segera setelah mulai putar
    } else if (state === YT.PlayerState.PAUSED) {
      isPlaying = false;
      setPlayIcon(false);
      elWaveform.classList.add('paused');
      updateProgress(); // Update posisi saat jeda
    } else if (state === YT.PlayerState.ENDED) {
      isPlaying = false;
      setPlayIcon(false);
      elWaveform.classList.add('paused');
      elOverlay.classList.remove('visible');
      elAlbumArt.classList.remove('playing');
      handleTrackEnd();
    } else if (state === YT.PlayerState.BUFFERING) {
      setStatus('Buffering...');
      updateProgress(); // Coba tampilkan durasi saat buffering
    }
  }

  function onPlayerError(event) {
    // Kode error YouTube: 2=param, 5=HTML5, 100=tidak ditemukan,
    // 101/150=embed diblokir pemilik
    const codes = {
      2:   'Parameter tidak valid.',
      5:   'Error HTML5 player.',
      100: 'Video tidak ditemukan (mungkin sudah dihapus).',
      101: 'Video tidak bisa diembed. Mencari alternatif...',
      150: 'Video tidak bisa diembed. Mencari alternatif...',
    };
    const msg = codes[event.data] || `Error YouTube (kode ${event.data})`;
    if (event.data === 101 || event.data === 150) {
      // Coba lagu berikutnya di queue atau cari ulang
      showError(msg);
      setTimeout(handleTrackEnd, 1500);
    } else {
      showError(msg);
      setPlayIcon(false);
    }
  }

  // ── Load & Play Video ─────────────────────────────────────────────────────
  function loadVideo(videoId) {
    if (!ytPlayer || !ytReady) {
      pendingVideoId = videoId;
      return;
    }
    clearProgressTimer();
    ytPlayer.loadVideoById(videoId);
    resetProgress();
  }

  function handleTrackEnd() {
    if (isRepeat && currentIdx >= 0) {
      loadVideo(queue[currentIdx].videoId);
      return;
    }
    if (isShuffle && queue.length > 1) {
      let idx;
      do { idx = Math.floor(Math.random() * queue.length); }
      while (idx === currentIdx);
      playQueueItem(idx);
      return;
    }
    if (currentIdx < queue.length - 1) {
      playQueueItem(currentIdx + 1);
    }
  }

  // ── Search & Resolve ──────────────────────────────────────────────────────
  async function search(query) {
    if (!query.trim()) return;
    hideError();
    setStatus('Mencari lagu...');

    try {
      const url = `${API_BASE}/api/search?q=${encodeURIComponent(query)}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);

      const resp = await fetch(url, { signal: controller.signal })
        .finally(() => clearTimeout(timer));

      if (!resp.ok) {
        throw new Error(`Server error: ${resp.status}`);
      }

      const data = await resp.json();
      hideStatus();

      if (!data.success) {
        throw new Error(data.message || 'Pencarian gagal.');
      }

      if (!data.youtube || !data.youtube.videoId) {
        throw new Error('Tidak ada video YouTube yang ditemukan untuk lagu ini.');
      }

      const item = {
        videoId:    data.youtube.videoId,
        title:      data.title   || data.youtube.title   || 'Unknown Title',
        artist:     data.artist  || data.youtube.channel || 'Unknown Artist',
        thumbnail:  data.thumbnailUrl || getThumbnail(data.youtube.videoId),
        source:     data.source  || 'youtube',
        spotifyUrl: data.spotifyUrl || '',
        youtubeUrl: data.youtube.url || `https://www.youtube.com/watch?v=${data.youtube.videoId}`,
      };

      // Tambah ke antrian dan putar
      addToQueue(item, true);

    } catch (err) {
      hideStatus();
      if (err.name === 'AbortError') {
        showError('Timeout: server terlalu lama merespons. Pastikan server.py berjalan.');
      } else {
        showError(err.message || 'Terjadi kesalahan saat mencari lagu.');
      }
    }
  }

  function getThumbnail(videoId) {
    return `https://img.youtube.com/vi/${videoId}/mqdefault.jpg`;
  }

  // ── Queue Management ──────────────────────────────────────────────────────
  function addToQueue(item, playNow = false) {
    // Cegah duplikat berurutan
    const last = queue[queue.length - 1];
    if (last && last.videoId === item.videoId) {
      if (playNow) playQueueItem(queue.length - 1);
      return;
    }

    queue.push(item);
    const idx = queue.length - 1;
    renderQueueItem(item, idx);
    showQueue();

    if (playNow) playQueueItem(idx);
  }

  function playQueueItem(idx) {
    if (idx < 0 || idx >= queue.length) return;
    currentIdx = idx;
    const item = queue[idx];

    // Update Now Playing UI
    elTitle.textContent  = item.title;
    elArtist.textContent = item.artist;
    elAlbumArt.src       = item.thumbnail || getThumbnail(item.videoId);
    elAlbumArt.alt       = item.title;

    // Badge source
    if (item.source === 'spotify') {
      elBadge.textContent = 'Spotify → YouTube';
      elBadge.className   = 'track-source-badge spotify';
    } else {
      elBadge.textContent = 'YouTube';
      elBadge.className   = 'track-source-badge';
    }

    // Link buttons
    elOpenYt.href        = item.youtubeUrl || `https://www.youtube.com/watch?v=${item.videoId}`;
    elOpenSpotify.href   = item.spotifyUrl || '#';
    elOpenSpotify.style.display = item.spotifyUrl ? 'inline-flex' : 'none';

    // Show player
    elPlayer.style.display = 'flex';
    elEmpty.style.display  = 'none';

    // Highlight queue item
    document.querySelectorAll('.queue-item').forEach((el, i) => {
      el.classList.toggle('active', i === idx);
    });

    // Load & play YouTube video
    loadVideo(item.videoId);
    setStatus(`Memutar: ${item.title}`);
    setTimeout(hideStatus, 3000);
  }

  function renderQueueItem(item, idx) {
    const li = document.createElement('li');
    li.className = 'queue-item';
    li.dataset.idx = idx;
    li.innerHTML = `
      <span class="queue-num">${idx + 1}</span>
      <img class="queue-thumb"
           src="${escHtml(item.thumbnail || getThumbnail(item.videoId))}"
           alt="${escHtml(item.title)}"
           onerror="this.src='https://img.youtube.com/vi/${escHtml(item.videoId)}/default.jpg'">
      <div class="queue-info">
        <div class="queue-title-text">${escHtml(item.title)}</div>
        <div class="queue-artist-text">${escHtml(item.artist)}</div>
      </div>
      <span class="queue-source ${item.source === 'spotify' ? 'spotify' : 'youtube'}">
        ${item.source === 'spotify' ? 'Spotify' : 'YT'}
      </span>
    `;
    li.addEventListener('click', () => playQueueItem(idx));
    elQueueList.appendChild(li);
  }

  function showQueue() {
    elQueue.style.display = elQueueList.children.length > 0 ? 'block' : 'none';
  }

  // ── Progress Bar ──────────────────────────────────────────────────────────
  function startProgressTimer() {
    clearProgressTimer();
    // Update segera, lalu setiap 500ms
    updateProgress();
    progressTimer = setInterval(updateProgress, 500);
  }

  function clearProgressTimer() {
    if (progressTimer) {
      clearInterval(progressTimer);
      progressTimer = null;
    }
  }

  function updateProgress() {
    if (!ytPlayer || seekDragging) return;
    try {
      const current  = ytPlayer.getCurrentTime() || 0;
      const duration = ytPlayer.getDuration()    || 0;
      // Selalu tampilkan waktu saat ini
      elTimeElapsed.textContent = fmtTime(current);
      if (duration > 0) {
        const pct = (current / duration) * 100;
        elProgressFill.style.width   = `${pct}%`;
        elProgressThumb.style.left   = `${pct}%`;
        elProgressWrap.setAttribute('aria-valuenow', Math.round(pct));
        elTimeDuration.textContent   = fmtTime(duration);
      } else {
        // Durasi belum tersedia — coba lagi dalam 800ms
        elTimeDuration.textContent = '0:00';
        setTimeout(updateProgress, 800);
      }
    } catch (e) { /* player mungkin belum siap */ }
  }

  function resetProgress() {
    elProgressFill.style.width   = '0%';
    elProgressThumb.style.left   = '0%';
    elTimeElapsed.textContent    = '0:00';
    elTimeDuration.textContent   = '0:00';
  }

  // Seek: klik pada progress bar
  function seekTo(e) {
    if (!ytPlayer) return;
    const rect  = elProgressWrap.querySelector('.progress-bar-bg').getBoundingClientRect();
    const pct   = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const dur   = ytPlayer.getDuration() || 0;
    if (dur > 0) {
      ytPlayer.seekTo(pct * dur, true);
      elProgressFill.style.width  = `${pct * 100}%`;
      elProgressThumb.style.left  = `${pct * 100}%`;
      elTimeElapsed.textContent   = fmtTime(pct * dur);
    }
  }

  elProgressWrap.addEventListener('click', seekTo);
  elProgressWrap.addEventListener('mousedown', (e) => {
    seekDragging = true;
    seekTo(e);
    const onMove = (e2) => { if (seekDragging) seekTo(e2); };
    const onUp   = ()   => { seekDragging = false; document.removeEventListener('mousemove', onMove); };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp, { once: true });
  });

  // ── Volume ────────────────────────────────────────────────────────────────
  function setVolume(val) {
    volume = Math.max(0, Math.min(100, val));
    elVolFill.style.width = `${volume}%`;
    elVolLabel.textContent = `${volume}%`;
    if (ytPlayer) ytPlayer.setVolume(volume);
    if (volume === 0) {
      isMuted = true;
      showMuteIcon(true);
    } else {
      isMuted = false;
      showMuteIcon(false);
    }
  }

  elVolWrap.addEventListener('click', (e) => {
    const rect = elVolWrap.querySelector('.volume-slider-bg').getBoundingClientRect();
    const pct  = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setVolume(Math.round(pct * 100));
  });
  elVolWrap.addEventListener('mousedown', (e) => {
    const onMove = (e2) => {
      const rect = elVolWrap.querySelector('.volume-slider-bg').getBoundingClientRect();
      const pct  = Math.max(0, Math.min(1, (e2.clientX - rect.left) / rect.width));
      setVolume(Math.round(pct * 100));
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', () =>
      document.removeEventListener('mousemove', onMove), { once: true }
    );
  });

  // ── Control Buttons ───────────────────────────────────────────────────────
  elBtnPlay.addEventListener('click', () => {
    if (!ytPlayer) return;
    if (isPlaying) {
      ytPlayer.pauseVideo();
    } else {
      ytPlayer.playVideo();
    }
  });

  elBtnPrev.addEventListener('click', () => {
    if (currentIdx > 0) {
      playQueueItem(currentIdx - 1);
    } else if (ytPlayer) {
      // Putar ulang dari awal
      ytPlayer.seekTo(0, true);
    }
  });

  elBtnNext.addEventListener('click', () => {
    if (currentIdx < queue.length - 1) {
      playQueueItem(currentIdx + 1);
    }
  });

  elBtnShuffle.addEventListener('click', () => {
    isShuffle = !isShuffle;
    elBtnShuffle.classList.toggle('active', isShuffle);
    elBtnShuffle.title = isShuffle ? 'Acak (Aktif)' : 'Acak';
  });

  elBtnRepeat.addEventListener('click', () => {
    isRepeat = !isRepeat;
    elBtnRepeat.classList.toggle('active', isRepeat);
    elBtnRepeat.title = isRepeat ? 'Ulangi (Aktif)' : 'Ulangi';
  });

  elBtnMute.addEventListener('click', () => {
    if (isMuted) {
      ytPlayer && ytPlayer.unMute();
      isMuted = false;
      showMuteIcon(false);
      setVolume(volume || 60);
    } else {
      ytPlayer && ytPlayer.mute();
      isMuted = true;
      showMuteIcon(true);
    }
  });

  function showMuteIcon(muted) {
    const volIcon  = elBtnMute.querySelector('.icon-vol');
    const muteIcon = elBtnMute.querySelector('.icon-mute');
    if (volIcon && muteIcon) {
      volIcon.style.display  = muted ? 'none' : '';
      muteIcon.style.display = muted ? '' : 'none';
    }
  }

  function setPlayIcon(playing) {
    const iconPlay  = elBtnPlay.querySelector('.icon-play');
    const iconPause = elBtnPlay.querySelector('.icon-pause');
    if (iconPlay && iconPause) {
      iconPlay.style.display  = playing ? 'none' : '';
      iconPause.style.display = playing ? '' : 'none';
    }
  }

  // ── Keyboard Shortcuts ────────────────────────────────────────────────────
  document.addEventListener('keydown', (e) => {
    // Jangan tangkap saat pengguna mengetik di input
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    switch (e.code) {
      case 'Space':
        e.preventDefault();
        elBtnPlay.click();
        break;
      case 'ArrowRight':
        e.preventDefault();
        if (ytPlayer) ytPlayer.seekTo((ytPlayer.getCurrentTime() || 0) + 10, true);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        if (ytPlayer) ytPlayer.seekTo(Math.max(0, (ytPlayer.getCurrentTime() || 0) - 10), true);
        break;
      case 'ArrowUp':
        e.preventDefault();
        setVolume(volume + 10);
        break;
      case 'ArrowDown':
        e.preventDefault();
        setVolume(volume - 10);
        break;
      case 'KeyN':
        elBtnNext.click();
        break;
      case 'KeyP':
        elBtnPrev.click();
        break;
      case 'KeyM':
        elBtnMute.click();
        break;
    }
  });

  // ── Search Form ───────────────────────────────────────────────────────────
  elSearchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = elSearch.value.trim();
    if (q) search(q);
  });

  elSearch.addEventListener('input', () => {
    elClear.style.display = elSearch.value ? 'flex' : 'none';
  });

  elClear.addEventListener('click', () => {
    elSearch.value = '';
    elClear.style.display = 'none';
    elSearch.focus();
  });

  // Hint chips
  document.querySelectorAll('.hint-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const hint = chip.dataset.hint;
      if (hint) {
        elSearch.value = hint;
        elClear.style.display = 'flex';
        search(hint);
      }
    });
  });

  // ── Sidebar Toggle (Mobile) ───────────────────────────────────────────────
  if (elSidebarToggle && elSidebar) {
    elSidebarToggle.addEventListener('click', () => {
      elSidebar.classList.toggle('open');
    });
    // Tutup sidebar saat klik di luar
    document.addEventListener('click', (e) => {
      if (elSidebar.classList.contains('open') &&
          !elSidebar.contains(e.target) &&
          e.target !== elSidebarToggle) {
        elSidebar.classList.remove('open');
      }
    });
  }

  // ── Error Dismiss ─────────────────────────────────────────────────────────
  elErrorDismiss.addEventListener('click', hideError);

  // ── Status / Error Helpers ─────────────────────────────────────────────────
  function setStatus(msg) {
    elStatusText.textContent = msg;
    elStatus.style.display   = 'flex';
    elSearchBtn.classList.add('loading');
  }

  function hideStatus() {
    elStatus.style.display = 'none';
    elSearchBtn.classList.remove('loading');
  }

  function showError(msg) {
    elErrorText.textContent = msg;
    elError.style.display   = 'flex';
    elSearchBtn.classList.remove('loading');
    setTimeout(hideError, 8000);
  }

  function hideError() {
    elError.style.display = 'none';
  }

  // ── Utilities ─────────────────────────────────────────────────────────────
  function fmtTime(sec) {
    const s = Math.floor(sec || 0);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${r.toString().padStart(2, '0')}`;
  }

  function escHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  async function loadSavedSongsPlaylist() {
    try {
      const resp = await fetch(`${API_BASE}/api/songs`);
      if (!resp.ok) return;
      const data = await resp.json();
      if (data.success && Array.isArray(data.songs) && data.songs.length > 0) {
        data.songs.forEach((song) => {
          // Support both youtubeVideoId field and extracting from youtubeUrl
          let videoId = song.youtubeVideoId;
          if (!videoId && song.youtubeUrl) {
            const m = song.youtubeUrl.match(/(?:youtube\.com\/(?:watch\?.*v=|v\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
            if (m) videoId = m[1];
          }
          if (!videoId) return; // skip songs with no playable video

          const hasSpotify = !!(song.spotifyUrl && song.spotifyUrl.includes('spotify.com'));
          const item = {
            videoId:    videoId,
            title:      song.title || 'Unknown Title',
            artist:     song.artist || 'Unknown Artist',
            thumbnail:  song.thumbnailUrl || getThumbnail(videoId),
            source:     hasSpotify ? 'spotify' : 'youtube',
            spotifyUrl: song.spotifyUrl || '',
            youtubeUrl: song.youtubeUrl || `https://www.youtube.com/watch?v=${videoId}`,
          };
          addToQueue(item, false);
        });
      }
    } catch (e) {
      console.warn('Could not load saved playlist songs:', e);
    }
  }

  // ── Init ──────────────────────────────────────────────────────────────────
  function init() {
    hideStatus();
    hideError();
    setVolume(80);
    elPlayer.style.display = 'none';
    elQueue.style.display  = 'none';
    elEmpty.style.display  = 'flex';

    // Memuat daftar lagu dari playlist
    loadSavedSongsPlaylist();

    // Cek URL parameter (misal: music.html?play=URL_SPOTIFY)
    const params    = new URLSearchParams(window.location.search);
    const autoPlay  = params.get('play');
    if (autoPlay) {
      elSearch.value = autoPlay;
      elClear.style.display = 'flex';
      search(autoPlay);
    }
  }

  // Jalankan setelah DOM siap
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
