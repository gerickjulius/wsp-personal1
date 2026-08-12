const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const fs = require('fs');
const path = require('path');

const app = express();

// ── Data storage ─────────────────────────────────────────────────────────
// IMPORTANT: Vercel's filesystem is READ-ONLY except for /tmp, and /tmp is
// wiped between deployments and often between cold starts. This means any
// songs added via the admin panel will NOT persist reliably on Vercel.
//
// For production use on Vercel, replace readSongs()/writeSongs() below with
// a real datastore, e.g. Vercel KV, Vercel Postgres, Upstash Redis, or
// Supabase. The functions are isolated here so swapping is a small change.
const SEED_FILE = path.join(__dirname, '..', 'data', 'songs.json');
const TMP_FILE = path.join('/tmp', 'songs.json');

function ensureTmpFile() {
  if (!fs.existsSync(TMP_FILE)) {
    try {
      const seed = fs.existsSync(SEED_FILE) ? fs.readFileSync(SEED_FILE, 'utf8') : '[]';
      fs.writeFileSync(TMP_FILE, seed, 'utf8');
    } catch (err) {
      console.error('Could not initialize /tmp songs file:', err);
    }
  }
}

function readSongs() {
  try {
    ensureTmpFile();
    const raw = fs.readFileSync(TMP_FILE, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    console.error('Error reading songs file:', err);
    return [];
  }
}

function writeSongs(songs) {
  try {
    ensureTmpFile();
    fs.writeFileSync(TMP_FILE, JSON.stringify(songs, null, 2), 'utf8');
    return true;
  } catch (err) {
    console.error('Error writing songs file:', err);
    return false;
  }
}

// ── Middleware ───────────────────────────────────────────────────────────
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const SESSION_SECRET = process.env.SESSION_SECRET || 'fallback_secret_key_change_in_production';
app.use(session({
  name: 'spotify_admin_sid',
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 24 * 60 * 60 * 1000
  }
}));
// NOTE: default express-session uses MemoryStore, which does NOT work
// reliably across serverless invocations (each request may hit a different
// instance). Admin login state may randomly appear logged-out. For real
// persistence, use connect-redis / Upstash / a JWT-based auth flow instead.

const rawAdminPassword = process.env.ADMIN_PASSWORD || '1234567890';
const adminPasswordHash = bcrypt.hashSync(rawAdminPassword, 10);

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { success: false, message: 'Too many login attempts from this IP. Please try again after 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false
});

function requireAuth(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  return res.status(401).json({ success: false, message: 'Unauthorized. Admin login required.' });
}

function parseSpotifyTrackId(inputUrl) {
  if (!inputUrl || typeof inputUrl !== 'string') return null;
  const cleaned = inputUrl.trim();
  const urlMatch = cleaned.match(/open\.spotify\.com\/(?:[a-zA-Z-]+\/)?track\/([a-zA-Z0-9]{22})/);
  if (urlMatch && urlMatch[1]) return urlMatch[1];
  const uriMatch = cleaned.match(/spotify:track:([a-zA-Z0-9]{22})/);
  if (uriMatch && uriMatch[1]) return uriMatch[1];
  return null;
}

async function fetchSpotifyOEmbed(trackId) {
  const canonicalUrl = `https://open.spotify.com/track/${trackId}`;
  const oembedApiUrl = `https://open.spotify.com/oembed?url=${encodeURIComponent(canonicalUrl)}`;
  try {
    const response = await fetch(oembedApiUrl);
    if (!response.ok) return null;
    const data = await response.json();
    return {
      title: data.title || 'Unknown Title',
      artist: data.author_name || 'Unknown Artist',
      thumbnailUrl: data.thumbnail_url || ''
    };
  } catch (err) {
    console.warn('Failed to fetch Spotify oEmbed:', err.message);
    return null;
  }
}

// ── API ENDPOINTS ───────────────────────────────────────────────────────
app.get('/api/songs', (req, res) => {
  const songs = readSongs();
  res.json({ success: true, songs });
});

app.post('/api/login', loginLimiter, (req, res) => {
  const { password } = req.body;
  if (!password) return res.status(400).json({ success: false, message: 'Password is required.' });
  const isMatch = bcrypt.compareSync(password, adminPasswordHash);
  if (!isMatch) return res.status(401).json({ success: false, message: 'Invalid admin password.' });
  req.session.isAdmin = true;
  res.json({ success: true, message: 'Login successful.' });
});

app.post('/api/logout', (req, res) => {
  req.session.destroy((err) => {
    if (err) return res.status(500).json({ success: false, message: 'Logout failed.' });
    res.clearCookie('spotify_admin_sid');
    res.json({ success: true, message: 'Logged out successfully.' });
  });
});

app.get('/api/auth/status', (req, res) => {
  const loggedIn = !!(req.session && req.session.isAdmin);
  res.json({ success: true, loggedIn });
});

app.get('/api/spotify/preview', requireAuth, async (req, res) => {
  const { url } = req.query;
  const trackId = parseSpotifyTrackId(url);
  if (!trackId) return res.status(400).json({ success: false, message: 'Invalid Spotify track URL.' });
  const meta = await fetchSpotifyOEmbed(trackId);
  res.json({
    success: true,
    trackId,
    canonicalUrl: `https://open.spotify.com/track/${trackId}`,
    title: meta ? meta.title : 'Spotify Track',
    artist: meta ? meta.artist : 'Spotify Artist',
    thumbnailUrl: meta ? meta.thumbnailUrl : ''
  });
});

app.post('/api/songs', requireAuth, async (req, res) => {
  const { spotifyUrl } = req.body;
  const trackId = parseSpotifyTrackId(spotifyUrl);
  if (!trackId) {
    return res.status(400).json({
      success: false,
      message: 'Invalid Spotify Track URL. Please provide a valid URL like: https://open.spotify.com/track/...'
    });
  }

  const songs = readSongs();
  const existing = songs.find(s => s.spotifyTrackId === trackId);
  if (existing) {
    return res.status(409).json({
      success: false,
      message: `Song already exists in playlist: "${existing.title}" by ${existing.artist}.`
    });
  }

  const meta = await fetchSpotifyOEmbed(trackId);
  const canonicalUrl = `https://open.spotify.com/track/${trackId}`;

  const newSong = {
    id: 'song_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
    spotifyUrl: canonicalUrl,
    spotifyTrackId: trackId,
    title: meta ? meta.title : `Track (${trackId})`,
    artist: meta ? meta.artist : 'Spotify Artist',
    thumbnailUrl: meta ? meta.thumbnailUrl : '',
    addedAt: new Date().toISOString()
  };

  songs.push(newSong);
  if (!writeSongs(songs)) {
    return res.status(500).json({ success: false, message: 'Failed to save song to database.' });
  }

  res.status(201).json({ success: true, message: 'Song added successfully!', song: newSong });
});

app.delete('/api/songs/:id', requireAuth, (req, res) => {
  const { id } = req.params;
  let songs = readSongs();
  const index = songs.findIndex(s => s.id === id);
  if (index === -1) return res.status(404).json({ success: false, message: 'Song not found.' });
  const deletedSong = songs.splice(index, 1)[0];
  if (!writeSongs(songs)) return res.status(500).json({ success: false, message: 'Failed to update database.' });
  res.json({ success: true, message: `Deleted "${deletedSong.title}".`, deletedId: id });
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('Unhandled Server Error:', err);
  res.status(500).json({ success: false, message: 'Internal server error.' });
});

// Export for Vercel serverless — DO NOT call app.listen() here.
module.exports = app;
