const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data', 'songs.json');

// Ensure data directory and file exist
if (!fs.existsSync(path.dirname(DATA_FILE))) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
}
if (!fs.existsSync(DATA_FILE)) {
  fs.writeFileSync(DATA_FILE, '[]', 'utf8');
}

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Session setup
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
    maxAge: 24 * 60 * 60 * 1000 // 24 hours
  }
}));

// Hash admin password at startup for secure in-memory comparison
const rawAdminPassword = process.env.ADMIN_PASSWORD || '1234567890';
const adminPasswordHash = bcrypt.hashSync(rawAdminPassword, 10);

// Rate limiter for login endpoint to prevent brute-force attacks
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // Max 10 failed login attempts per IP
  message: { success: false, message: 'Too many login attempts from this IP. Please try again after 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false
});

// Middleware: Require Admin Authentication
function requireAuth(req, res, next) {
  if (req.session && req.session.isAdmin) {
    return next();
  }
  return res.status(401).json({ success: false, message: 'Unauthorized. Admin login required.' });
}

// Helper: Extract Spotify Track ID from URL or URI
function parseSpotifyTrackId(inputUrl) {
  if (!inputUrl || typeof inputUrl !== 'string') return null;
  const cleaned = inputUrl.trim();
  
  // Format: https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT or with intl prefix
  const urlMatch = cleaned.match(/open\.spotify\.com\/(?:[a-zA-Z-]+\/)?track\/([a-zA-Z0-9]{22})/);
  if (urlMatch && urlMatch[1]) return urlMatch[1];
  
  // Format: spotify:track:4cOdK2wGLETKBW3PvgPWqT
  const uriMatch = cleaned.match(/spotify:track:([a-zA-Z0-9]{22})/);
  if (uriMatch && uriMatch[1]) return uriMatch[1];

  return null;
}

// Helper: Read songs data securely
function readSongs() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    console.error('Error reading songs file:', err);
    return [];
  }
}

// Helper: Write songs data securely
function writeSongs(songs) {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(songs, null, 2), 'utf8');
    return true;
  } catch (err) {
    console.error('Error writing songs file:', err);
    return false;
  }
}

// Helper: Fetch oEmbed metadata from Spotify API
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

// ================= API ENDPOINTS =================

// Public: Get all saved Spotify tracks
app.get('/api/songs', (req, res) => {
  const songs = readSongs();
  res.json({ success: true, songs });
});

// Admin Login
app.post('/api/login', loginLimiter, (req, res) => {
  const { password } = req.body;
  if (!password) {
    return res.status(400).json({ success: false, message: 'Password is required.' });
  }

  const isMatch = bcrypt.compareSync(password, adminPasswordHash);
  if (!isMatch) {
    return res.status(401).json({ success: false, message: 'Invalid admin password.' });
  }

  req.session.isAdmin = true;
  res.json({ success: true, message: 'Login successful.' });
});

// Admin Logout
app.post('/api/logout', (req, res) => {
  req.session.destroy((err) => {
    if (err) {
      return res.status(500).json({ success: false, message: 'Logout failed.' });
    }
    res.clearCookie('spotify_admin_sid');
    res.json({ success: true, message: 'Logged out successfully.' });
  });
});

// Auth Status check
app.get('/api/auth/status', (req, res) => {
  const loggedIn = !!(req.session && req.session.isAdmin);
  res.json({ success: true, loggedIn });
});

// Admin: Preview Spotify URL metadata
app.get('/api/spotify/preview', requireAuth, async (req, res) => {
  const { url } = req.query;
  const trackId = parseSpotifyTrackId(url);
  
  if (!trackId) {
    return res.status(400).json({ success: false, message: 'Invalid Spotify track URL.' });
  }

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

// Admin: Add new Spotify Track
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
  
  // Prevent duplication
  const existing = songs.find(s => s.spotifyTrackId === trackId);
  if (existing) {
    return res.status(409).json({ 
      success: false, 
      message: `Song already exists in playlist: "${existing.title}" by ${existing.artist}.` 
    });
  }

  // Fetch oEmbed info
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

// Admin: Delete a Spotify Track by ID
app.delete('/api/songs/:id', requireAuth, (req, res) => {
  const { id } = req.params;
  let songs = readSongs();
  
  const index = songs.findIndex(s => s.id === id);
  if (index === -1) {
    return res.status(404).json({ success: false, message: 'Song not found.' });
  }

  const deletedSong = songs.splice(index, 1)[0];
  if (!writeSongs(songs)) {
    return res.status(500).json({ success: false, message: 'Failed to update database.' });
  }

  res.json({ success: true, message: `Deleted "${deletedSong.title}".`, deletedId: id });
});

// Serve static HTML files and assets
app.use(express.static(__dirname));

// Fallback route for static website pages
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('Unhandled Server Error:', err);
  res.status(500).json({ success: false, message: 'Internal server error.' });
});

app.listen(PORT, () => {
  console.log(`====================================================`);
  console.log(` Spotify Personal Website Server is running!`);
  console.log(` URL: http://localhost:${PORT}`);
  console.log(` Admin URL: http://localhost:${PORT}/admin.html`);
  console.log(`====================================================`);
});
