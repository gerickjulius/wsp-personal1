/**
 * Floating Local MP3 Music Player
 * 100% Offline & Local - Works with HTML5 Audio
 *
 * Local Tracks:
 * 1. Nadin Amizah - Rayuan Perempuan Gila (Lyric Video).mp3
 * 2. Sam Smith - I'm Not The Only One (Lyric Video).mp3
 */

(function () {
  'use strict';

  if (window.__spotifyPlayerInitialized) return;
  window.__spotifyPlayerInitialized = true;

  // Default Local MP3 Tracks
  const DEFAULT_LOCAL_SONGS = [
    {
      id: 'song_nadin_rayuan',
      title: 'Rayuan Perempuan Gila',
      artist: 'Nadin Amizah',
      src: 'Nadin Amizah - Rayuan Perempuan Gila (Lyric Video).mp3'
    },
    {
      id: 'song_sam_smith',
      title: "I'm Not The Only One",
      artist: 'Sam Smith',
      src: "Sam Smith - I'm Not The Only One (Lyric Video).mp3"
    }
  ];

  // State
  let songsList = [...DEFAULT_LOCAL_SONGS];
  let currentSongId = null;
  let isExpanded = false;
  let audio = new Audio();

  // Create Player DOM
  function createPlayerDOM() {
    const root = document.createElement('div');
    root.id = 'spotify-player-root';
    root.innerHTML = `
      <!-- Floating Card -->
      <div id="spotify-player-card" class="collapsed" aria-label="Music Player">

        <!-- Header -->
        <div class="sp-header">
          <div class="sp-header-brand">
            <div class="sp-brand-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/>
              </svg>
            </div>
            <span class="sp-brand-title" id="sp-brand-title">Music Player</span>
          </div>
        </div>

        <!-- Now Playing Card -->
        <div class="sp-now-playing" id="sp-now-playing">
          <div class="sp-album-wrap">
            <div class="sp-music-icon-badge">🎵</div>
            <div class="sp-wave-overlay" id="sp-wave-overlay" style="display:none;">
              <div class="sp-wave">
                <span></span><span></span><span></span><span></span><span></span>
              </div>
            </div>
          </div>
          <div class="sp-track-meta">
            <div class="sp-now-title" id="sp-now-title">Select a Song</div>
            <div class="sp-now-artist" id="sp-now-artist">Local Player</div>
          </div>
        </div>

        <!-- Progress Bar -->
        <div class="sp-progress-row" id="sp-progress-row">
          <span class="sp-time" id="sp-time-elapsed">0:00</span>
          <div class="sp-progress-bar" id="sp-progress-bar">
            <div class="sp-progress-fill" id="sp-progress-fill"></div>
          </div>
          <span class="sp-time" id="sp-time-total">0:00</span>
        </div>

        <!-- Controls -->
        <div class="sp-controls" id="sp-controls">
          <button class="sp-ctrl-btn" id="sp-btn-prev" title="Sebelumnya">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/>
            </svg>
          </button>
          <button class="sp-ctrl-btn sp-play-btn" id="sp-btn-play" title="Putar / Jeda">
            <svg class="sp-icon-play" width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
            <svg class="sp-icon-pause" width="20" height="20" viewBox="0 0 24 24" fill="currentColor" style="display:none;"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>
          </button>
          <button class="sp-ctrl-btn" id="sp-btn-next" title="Selanjutnya">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/>
            </svg>
          </button>
        </div>

        <!-- Playlist -->
        <div class="sp-playlist-header">Daftar Lagu MP3</div>
        <div class="sp-tracks-scroll" id="sp-tracks-list"></div>
      </div>

      <!-- Toggle FAB -->
      <button id="spotify-toggle-btn" title="Buka Pemutar Musik">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/>
        </svg>
      </button>
    `;
    document.body.appendChild(root);

    // Toggle Card Visibility
    document.getElementById('spotify-toggle-btn').addEventListener('click', function () {
      isExpanded = !isExpanded;
      document.getElementById('spotify-player-card').classList.toggle('collapsed', !isExpanded);
    });

    // Progress Bar Click Seek
    document.getElementById('sp-progress-bar').addEventListener('click', function (e) {
      if (!audio || !audio.duration) return;
      const rect = this.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      audio.currentTime = pct * audio.duration;
      updateTimeDisplay();
    });

    // Button Events
    document.getElementById('sp-btn-play').addEventListener('click', togglePlay);
    document.getElementById('sp-btn-prev').addEventListener('click', playPrev);
    document.getElementById('sp-btn-next').addEventListener('click', playNext);
  }

  // Audio Event Handlers
  function initAudioListeners() {
    audio.addEventListener('loadedmetadata', updateTimeDisplay);
    audio.addEventListener('timeupdate', updateTimeDisplay);
    audio.addEventListener('play', () => setPlayState(true));
    audio.addEventListener('pause', () => setPlayState(false));
    audio.addEventListener('ended', playNext);
    audio.addEventListener('error', function (e) {
      console.warn('Audio playback error:', e);
      setPlayState(false);
    });
  }

  function setPlayState(isPlaying) {
    const btn = document.getElementById('sp-btn-play');
    const wave = document.getElementById('sp-wave-overlay');
    if (btn) {
      btn.querySelector('.sp-icon-play').style.display = isPlaying ? 'none' : '';
      btn.querySelector('.sp-icon-pause').style.display = isPlaying ? '' : 'none';
    }
    if (wave) {
      wave.style.display = isPlaying ? 'flex' : 'none';
    }
  }

  function togglePlay() {
    if (!audio.src) {
      if (songsList.length > 0) playSong(songsList[0]);
      return;
    }
    if (audio.paused) {
      audio.play().catch(err => console.warn('Play interrupted:', err));
    } else {
      audio.pause();
    }
  }

  function playPrev() {
    const idx = songsList.findIndex(s => s.id === currentSongId);
    if (idx > 0) {
      playSong(songsList[idx - 1]);
    } else if (songsList.length > 0) {
      playSong(songsList[songsList.length - 1]);
    }
  }

  function playNext() {
    const idx = songsList.findIndex(s => s.id === currentSongId);
    if (idx >= 0 && idx < songsList.length - 1) {
      playSong(songsList[idx + 1]);
    } else if (songsList.length > 0) {
      playSong(songsList[0]);
    }
  }

  function playSong(song) {
    if (!song) return;
    currentSongId = song.id;

    // Resolve audio source URL (handle space characters safely)
    const audioPath = song.src || song.audioUrl || '';
    if (audioPath) {
      audio.src = encodeURI(audioPath);
      audio.play().catch(err => console.warn('Audio play error:', err));
    }

    // Update UI
    const titleEl = document.getElementById('sp-now-title');
    const artistEl = document.getElementById('sp-now-artist');

    if (titleEl) titleEl.textContent = song.title || 'Unknown Title';
    if (artistEl) artistEl.textContent = song.artist || 'Unknown Artist';

    // Active Playlist Item Highlight
    document.querySelectorAll('.sp-track-item').forEach(item => {
      item.classList.toggle('active', item.dataset.songId === song.id);
    });
  }

  function updateTimeDisplay() {
    const cur = audio.currentTime || 0;
    const dur = audio.duration || 0;

    const elapEl = document.getElementById('sp-time-elapsed');
    const totalEl = document.getElementById('sp-time-total');
    const fillEl = document.getElementById('sp-progress-fill');

    if (elapEl) elapEl.textContent = fmtTime(cur);
    if (totalEl) totalEl.textContent = dur > 0 ? fmtTime(dur) : '0:00';

    if (fillEl) {
      const pct = dur > 0 ? (cur / dur) * 100 : 0;
      fillEl.style.width = pct + '%';
    }
  }

  function fmtTime(sec) {
    const s = Math.floor(sec || 0);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${r.toString().padStart(2, '0')}`;
  }

  // Render Playlist
  function renderPlaylist(songs) {
    const listEl = document.getElementById('sp-tracks-list');
    if (!listEl) return;

    if (!songs || songs.length === 0) {
      listEl.innerHTML = `<div style="font-size:11px;color:rgba(237,234,224,0.5);padding:8px 0;text-align:center;">Belum ada lagu.</div>`;
      return;
    }

    listEl.innerHTML = '';
    songs.forEach((song) => {
      const item = document.createElement('button');
      item.className = `sp-track-item ${song.id === currentSongId ? 'active' : ''}`;
      item.dataset.songId = song.id;
      item.innerHTML = `
        <div class="sp-track-icon-badge">🎵</div>
        <div class="sp-track-info">
          <div class="sp-track-title">${escHtml(song.title)} <span style="font-size:8px;background:rgba(201,162,75,0.2);color:#C9A24B;border:1px solid rgba(201,162,75,0.4);padding:1px 4px;border-radius:4px;margin-left:4px;">MP3</span></div>
          <div class="sp-track-artist">${escHtml(song.artist)}</div>
        </div>
      `;
      item.addEventListener('click', () => playSong(song));
      listEl.appendChild(item);
    });
  }

  function loadLocalPlaylist() {
    renderPlaylist(songsList);
    if (songsList.length > 0 && !currentSongId) {
      playSong(songsList[0]);
      audio.pause();
    }
  }

  function escHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  window.refreshSpotifyPlayer = loadLocalPlaylist;

  function init() {
    createPlayerDOM();
    initAudioListeners();
    loadLocalPlaylist();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
