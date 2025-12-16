// Helpers
const $ = (id) => document.getElementById(id);
const showJSON = (el, data) => el.textContent = JSON.stringify(data, null, 2);

// 1) Trip Planner
$("btnPlan").addEventListener("click", async () => {
  const payload = {
    budget: $("planBudget").value.trim(),
    days: Number($("planDays").value || 0),
    climate: $("planClimate").value.trim(),
    interest: $("planInterest").value.trim()
  };
  $("planOutput").textContent = "Generating plan...";

  try {
    const r = await fetch("/api/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    // ✅ Change from JSON to plain text
    const data = await r.text();

    // ✅ Display nicely with line breaks
    $("planOutput").innerHTML = data.replace(/\n/g, "<br>");
  } catch (e) {
    $("planOutput").textContent = "Failed to generate plan.";
  }
});

// 2) Map & Routes
let map, routeLayer;

function ensureMap() {
  if (!map) {
    map = L.map("map").setView([20.5937, 78.9629], 5); // India view
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(map);
  }
}

$("btnRoute").addEventListener("click", async () => {
  ensureMap();
  const start = $("routeStart").value.trim();
  const end = $("routeEnd").value.trim();
  $("routeInfo").textContent = "Calculating route...";

  try {
    const r = await fetch(`/api/route?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`);
    const data = await r.json();
    if (data.error) throw new Error(data.error);

    const route = data.route && data.route.routes && data.route.routes[0];
    if (!route) throw new Error("No route found");

    // Draw polyline
    const coords = route.geometry.coordinates.map(([lon, lat]) => [lat, lon]);

    if (routeLayer) routeLayer.remove();
    routeLayer = L.polyline(coords, { weight: 5 }).addTo(map);
    map.fitBounds(routeLayer.getBounds(), { padding: [20, 20] });

    const km = (route.distance / 1000).toFixed(1);
    const mins = Math.round(route.duration / 60);
    $("routeInfo").textContent = `Distance: ${km} km • Duration: ~${mins} min`;
  } catch (e) {
    $("routeInfo").textContent = "Routing failed. " + e.message;
  }
});

// 3) Weather
$("btnWeather").addEventListener("click", async () => {
  const city = $("weatherCity").value.trim();
  if (!city) return;
  $("weatherOutput").textContent = "Fetching weather...";
  try {
    const r = await fetch(`/api/weather?city=${encodeURIComponent(city)}`);
    const data = await r.json();
    if (data.error) throw new Error(data.error);
    showJSON($("weatherOutput"), {
      city: data.name,
      temp_c: data.main?.temp,
      feels_like_c: data.main?.feels_like,
      humidity: data.main?.humidity,
      weather: data.weather?.[0]?.description,
      wind_mps: data.wind?.speed
    });
  } catch (e) {
    $("weatherOutput").textContent = "Failed to fetch weather. " + e.message;
  }
});

// 4) Hotels & Food
// Initialize map once
// Initialize map
let placesMap = L.map("placesMap").setView([20.5937, 78.9629], 5); // Default India view
L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: '&copy; <a href="https://openstreetmap.org">OpenStreetMap</a> contributors'
}).addTo(placesMap);

// Group for markers
let placesMarkers = L.layerGroup().addTo(placesMap);

// Button click handler
$("btnPlaces").addEventListener("click", async () => {
  const city = $("placesCity").value.trim();
  const type = $("placesType").value;
  if (!city) return;

  const list = $("placesList");
  list.innerHTML = "Searching...";

  try {
    const r = await fetch(`/api/places?city=${encodeURIComponent(city)}&type=${encodeURIComponent(type)}`);
    const data = await r.json();
    if (data.error) throw new Error(data.error);

    if (!data.places || !data.places.length) {
      list.innerHTML = "<div class='muted'>No results found.</div>";
      placesMarkers.clearLayers();
      return;
    }

    list.innerHTML = "";
    placesMarkers.clearLayers();

    let bounds = [];

    data.places.forEach(p => {
      // Handle both formats
      const lat = p.lat || (p.point && p.point.lat);
      const lon = p.lon || (p.point && p.point.lon);

      if (lat && lon) {
        const marker = L.marker([lat, lon]).addTo(placesMarkers);
        marker.bindPopup(`
          <strong>${p.name || "(Unnamed)"}</strong><br/>
          ${p.kinds || ""}<br/>
          Rating: ${p.rate ?? "N/A"}
        `);
        bounds.push([lat, lon]);
      }
    });

    list.innerHTML = `<div><strong>${data.places.length}</strong> results displayed on the map.</div>`;

    if (bounds.length) {
      placesMap.fitBounds(bounds, { padding: [50, 50] });
    }
  } catch (e) {
    $("placesList").innerHTML = "Places search failed. " + e.message;
    placesMarkers.clearLayers();
  }
});

// Navigation: Show one feature at a time
document.querySelectorAll(".feature-nav button").forEach(btn => {
  btn.addEventListener("click", () => {
    // Hide all
    document.querySelectorAll(".card").forEach(sec => sec.classList.remove("active"));

    // Show selected
    const target = btn.getAttribute("data-target");
    document.getElementById(target).classList.add("active");
  });
});



// 5) Expense Tracker
async function refreshExpenses() {
  const r = await fetch("/api/expenses");
  const items = await r.json();
  const container = $("expensesList");
  if (!items.length) {
    container.innerHTML = "<div class='muted'>No expenses yet.</div>";
    $("expenseTotal").textContent = "";
    return;
  }
  const rows = items.map(e => `
    <tr>
      <td>${e.title}</td>
      <td>${e.category || ""}</td>
      <td>${e.date || ""}</td>
      <td>${e.amount.toFixed(2)}</td>
      <td><button data-id="${e.id}" class="del">Delete</button></td>
    </tr>`).join("");

  container.innerHTML = `
    <table>
      <thead><tr><th>Title</th><th>Category</th><th>Date</th><th>Amount</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  `;

  // total
  const total = items.reduce((s, e) => s + Number(e.amount || 0), 0);
  $("expenseTotal").textContent = "Total Spent: " + total.toFixed(2);

  // bind deletes
  container.querySelectorAll("button.del").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-id");
      await fetch(`/api/expenses/${id}`, { method: "DELETE" });
      refreshExpenses();
    });
  });
}
$("btnAddExpense").addEventListener("click", async () => {
  const payload = {
    title: $("expTitle").value.trim(),
    amount: Number($("expAmount").value || 0),
    category: $("expCategory").value.trim(),
    date: $("expDate").value
  };
  if (!payload.title || !payload.amount) {
    alert("Please provide a title and amount.");
    return;
  }
  await fetch("/api/expenses", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  $("expTitle").value = "";
  $("expAmount").value = "";
  $("expCategory").value = "";
  $("expDate").value = "";
  refreshExpenses();
});

// On load
refreshExpenses();



