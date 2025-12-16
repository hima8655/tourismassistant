import express from "express";
import path from "path";
import fs from "fs";
import dotenv from "dotenv";
import { GoogleGenerativeAI } from "@google/generative-ai";

// Load env
dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

// Basic safety checks
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const OPENWEATHER_API_KEY = process.env.OPENWEATHER_API_KEY || "";
const OPENTRIPMAP_API_KEY = process.env.OPENTRIPMAP_API_KEY || "";

if (!GEMINI_API_KEY) console.warn("⚠️  Missing GEMINI_API_KEY in .env (Trip Planner will be disabled).");
if (!OPENWEATHER_API_KEY) console.warn("⚠️  Missing OPENWEATHER_API_KEY in .env (Weather feature will be disabled).");
if (!OPENTRIPMAP_API_KEY) console.warn("⚠️  Missing OPENTRIPMAP_API_KEY in .env (Hotels/Food feature will be limited).");

// Data folder for expenses
const DATA_DIR = path.join(process.cwd(), "data");
const EXPENSES_FILE = path.join(DATA_DIR, "expenses.json");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR);
if (!fs.existsSync(EXPENSES_FILE)) fs.writeFileSync(EXPENSES_FILE, JSON.stringify({ expenses: [] }, null, 2));

// Simple in-memory cache (avoid hammering external APIs)
const cache = {
  geocode: new Map(),  // key: query -> {lat, lon}
  weather: new Map(),  // key: city -> {data, ts}
};
const WEATHER_TTL_MS = 5 * 60 * 1000; // 5 minutes

// Middlewares
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

// Serve frontend from /public on the same port
app.use(express.static(path.join(process.cwd(), "public")));

// ---------- Utilities ----------
async function geocodeCity(query) {
  const key = query.trim().toLowerCase();
  if (cache.geocode.has(key)) return cache.geocode.get(key);

  // Nominatim geocoding (OSM)
  const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&limit=1`;
  const resp = await fetch(url, { headers: { "User-Agent": "SmartTourismAssistant/1.0 (edu-demo)" } });
  if (!resp.ok) throw new Error(`Geocoding failed: ${resp.status}`);
  const arr = await resp.json();
  if (!arr.length) throw new Error("No results for geocoding");
  const { lat, lon } = arr[0];
  const result = { lat: parseFloat(lat), lon: parseFloat(lon) };
  cache.geocode.set(key, result);
  return result;
}

function readExpenses() {
  const raw = fs.readFileSync(EXPENSES_FILE, "utf8");
  return JSON.parse(raw);
}
function writeExpenses(data) {
  fs.writeFileSync(EXPENSES_FILE, JSON.stringify(data, null, 2));
}

// ---------- Routes ----------

// 1) Trip Planner (Gemini)
app.post("/api/plan", async (req, res) => {
  try {
    if (!GEMINI_API_KEY) return res.status(500).send("Gemini API key not configured.");
    const { budget, days, climate, interest } = req.body;

    const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
    const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });

    const prompt = `
You are a smart tourism assistant. Based on the user's inputs:
- Budget (INR): ${budget}
- Duration (Days): ${days}
- Preferred Climate: ${climate}
- Interests: ${interest}

Prepare a clear and detailed TRIP PLAN.  
Write the answer in a structured format with headings and lists, not in JSON.  

The trip plan must include:
1. Trip Summary – a short 2–3 line overview.  
2. Recommended Destinations – list 2–3 cities or places suitable for the climate and interests.  
3. Day-wise Itinerary – for each day, give a title and list of 2–3 activities.  
4. Packing Suggestions – items the traveler should carry.  
5. Local Food Specialties – 2–3 popular dishes to try.  
6. Cautions & Tips – safety advice, budget tips, or travel hacks.  

Keep the language friendly and travel-guide style.  
Do not return JSON or code formatting, only plain text with headings and bullet points.
`;

    const result = await model.generateContent(prompt);
    const text = result.response.text();

    // ✅ Send plain text instead of JSON
    res.send(text);
  } catch (err) {
    console.error("Plan error:", err);
    res.status(500).send("Failed to generate plan: " + String(err.message || err));
  }
});

// 2) Map & Routes
// 2a) Geocode helper
app.get("/api/geocode", async (req, res) => {
  try {
    const { q } = req.query;
    if (!q) return res.status(400).json({ error: "Missing q" });
    const coords = await geocodeCity(q);
    res.json(coords);
  } catch (err) {
    res.status(500).json({ error: "Geocode failed", details: String(err.message || err) });
  }
});

// 2b) Route between two places (OSRM demo server)
app.get("/api/route", async (req, res) => {
  try {
    const { start, end } = req.query;
    if (!start || !end) return res.status(400).json({ error: "Missing start or end" });

    // start & end can be "city name" or "lat,lon"
    async function parsePoint(input) {
      if (/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(input)) {
        const [lat, lon] = input.split(",").map(Number);
        return { lat, lon };
      } else {
        return geocodeCity(input);
      }
    }

    const A = await parsePoint(start);
    const B = await parsePoint(end);

    const url = `https://router.project-osrm.org/route/v1/driving/${A.lon},${A.lat};${B.lon},${B.lat}?overview=full&geometries=geojson&steps=true`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`Routing failed: ${r.status}`);
    const data = await r.json();
    res.json({ start: A, end: B, route: data });
  } catch (err) {
    console.error("Route error:", err);
    res.status(500).json({ error: "Routing failed", details: String(err.message || err) });
  }
});

// 3) Weather (OpenWeatherMap)
app.get("/api/weather", async (req, res) => {
  try {
    if (!OPENWEATHER_API_KEY) return res.status(500).json({ error: "OpenWeather API key not configured." });
    const { city } = req.query;
    if (!city) return res.status(400).json({ error: "Missing city" });

    const now = Date.now();
    const cached = cache.weather.get(city.toLowerCase());
    if (cached && now - cached.ts < WEATHER_TTL_MS) {
      return res.json(cached.data);
    }

    const url = `https://api.openweathermap.org/data/2.5/weather?q=${encodeURIComponent(
      city
    )}&appid=${OPENWEATHER_API_KEY}&units=metric`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`Weather failed: ${r.status}`);
    const data = await r.json();

    cache.weather.set(city.toLowerCase(), { data, ts: now });
    res.json(data);
  } catch (err) {
    console.error("Weather error:", err);
    res.status(500).json({ error: "Failed to fetch weather", details: String(err.message || err) });
  }
});

// 4) Hotels & Food (OpenTripMap)
// type: hotel | restaurant | resort
app.get("/api/places", async (req, res) => {
  try {
    if (!OPENTRIPMAP_API_KEY) {
      return res.status(500).json({ error: "OpenTripMap API key not configured." });
    }

    const { city, type } = req.query;
    if (!city) return res.status(400).json({ error: "Missing city" });

    // Get coordinates of the city
    const { lat, lon } = await geocodeCity(city);

    // Map "type" to OpenTripMap kinds
    let kinds = "";
    switch ((type || "").toLowerCase()) {
      case "hotel":
      case "resort":
        kinds = "other_hotels,accomodations";
        break;
      case "restaurant":
      case "food":
        kinds = "foods,restaurants,cafes,fast_food";
        break;
      default:
        kinds = "foods,restaurants,cafes,fast_food,other_hotels,accomodations";
        break;
    }

    // Search radius and limit
    const radius = 100000;
    const limit = 100;

    const listUrl = `https://api.opentripmap.com/0.1/en/places/radius?apikey=${OPENTRIPMAP_API_KEY}&radius=${radius}&lon=${lon}&lat=${lat}&kinds=${encodeURIComponent(
      kinds
    )}&limit=${limit}`;

    const listResp = await fetch(listUrl);
    if (!listResp.ok) throw new Error(`Places search failed: ${listResp.status}`);
    const listData = await listResp.json();

    // Ensure we include coordinates for the map
    const places = (listData.features || []).map((f) => ({
      xid: f.properties.xid,
      name: f.properties.name || "Unnamed Place",
      rate: f.properties.rate ?? null,
      kinds: f.properties.kinds || "",
      point: f.geometry?.coordinates
        ? { lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }
        : null,
    }));

    res.json({
      city,
      center: { lat, lon },
      places,
    });
  } catch (err) {
    console.error("Places error:", err);
    res.status(500).json({
      error: "Failed to fetch places",
      details: String(err.message || err),
    });
  }
});


// 5) Expense Tracker (file persistence)
app.get("/api/expenses", (req, res) => {
  try {
    const data = readExpenses();
    res.json(data.expenses || []);
  } catch (err) {
    res.status(500).json({ error: "Failed reading expenses" });
  }
});

app.post("/api/expenses", (req, res) => {
  try {
    const { title, amount, category, date } = req.body;
    if (!title || !amount) return res.status(400).json({ error: "Missing title or amount" });

    const data = readExpenses();
    const expense = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2),
      title,
      amount: Number(amount),
      category: category || "General",
      date: date || new Date().toISOString().slice(0, 10)
    };
    data.expenses.push(expense);
    writeExpenses(data);
    res.json(expense);
  } catch (err) {
    res.status(500).json({ error: "Failed to add expense" });
  }
});

app.delete("/api/expenses/:id", (req, res) => {
  try {
    const { id } = req.params;
    const data = readExpenses();
    const before = data.expenses.length;
    data.expenses = data.expenses.filter((e) => e.id !== id);
    const after = data.expenses.length;
    writeExpenses(data);
    res.json({ removed: before - after });
  } catch (err) {
    res.status(500).json({ error: "Failed to delete expense" });
  }
});

// Fallback to index.html for SPA-ish routing (if needed)
app.get("*", (req, res) => {
  res.sendFile(path.join(process.cwd(), "public", "index.html"));
});

// Start server safely (avoid EADDRINUSE surprises by clear log)
app.listen(PORT, () => {
  console.log(`✅ Smart Tourism Assistant running at http://localhost:${PORT}`);
});
