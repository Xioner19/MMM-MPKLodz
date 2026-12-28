Module.register("MMM-MPKLodz", {
  defaults: {
    stopId: "572",
    offlineFallback: false,
    lines: [],
    directions: [],
    updateInterval: 60000,
    fade: true,
    fadePoint: 0.25,
    maxEntries: 10,
    redThreshold: 2,
    showAmenities: true
  },

  getTranslations() {
    return {
      de: "translations/de.json",
      en: "translations/en.json",
      pl: "translations/pl.json",
      uk: "translations/uk.json"
    };
  },

  start() {
    this.board = null;
    this.departures = [];
    this.stopName = "";
    this.tickerMessage = "";
    this.sequence = 0;
    try {
      this.matchesDeparture = this.createFilter();
    } catch (error) {
      this.tickerMessage = `Error: ${error.message}`;
      return;
    }
    this.resume();
  },

  createFilter() {
    const normalize = value => String(value).trim().replace(/\s+/g, " ")
      .toUpperCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("Ł", "L");

    const values = key => {
      const list = this.config[key];
      if (!Array.isArray(list) || list.some(item =>
        !(typeof item === "string" || (key === "lines" && Number.isInteger(item))) ||
        !normalize(item))) {
        throw new Error(`Invalid ${key} filter`);
      }
      return new Set(list.map(normalize));
    };

    const lines = values("lines");
    const directions = values("directions");
    return dep => (!lines.size || lines.has(normalize(dep.route))) &&
      (!directions.size || directions.has(normalize(dep.direction)));
  },

  getStyles() {
    return ["MMM-MPKLodz.css", "font-awesome.css"];
  },

  suspend() {
    clearInterval(this.timer);
    clearInterval(this.clockTimer);
    this.requestId = null;
  },

  resume() {
    this.suspend();
    if (!this.matchesDeparture) return;
    const interval = this.config.updateInterval;
    if (!Number.isInteger(interval) || interval < 20000 || interval > 60000) {
      this.tickerMessage = "Error: updateInterval must be 20000–60000 ms";
      return;
    }
    this.refreshTimes();
    this.fetchDepartures();
    this.timer = setInterval(() => this.fetchDepartures(), interval);
    this.clockTimer = setInterval(() => this.refreshTimes(), 1000);
  },

  fetchDepartures() {
    this.requestId = `${Date.now()}-${++this.sequence}`;
    this.sendSocketNotification("GET_DEPARTURES", {
      instanceId: this.identifier,
      requestId: this.requestId,
      stopId: this.config.stopId,
      offlineFallback: this.config.offlineFallback
    });
  },

  socketNotificationReceived(notification, payload) {
    if (!this.requestId || payload?.instanceId !== this.identifier ||
        payload.requestId !== this.requestId) return;

    const previousStop = this.stopName;
    const previousMessage = this.tickerMessage;
    if (notification === "DEPARTURES") {
      // Each instance filters its own copy before maxEntries and local expiry.
      const departures = payload.departures.filter(this.matchesDeparture);
      this.board = { ...payload, departures };
      this.nextExpiry = this.predictionExpiry(departures);
      this.stopName = payload.stopName;
      if (!payload.scheduled) this.tickerMessage = payload.tickerMessage;
    } else if (notification === "DEPARTURES_ERROR") {
      if (this.board?.scheduled) {
        this.board = null;
        this.stopName = "";
      }
      this.tickerMessage = `Error: ${payload.message}`;
    } else {
      return;
    }
    this.requestId = null;
    this.refreshTimes(previousStop !== this.stopName || previousMessage !== this.tickerMessage);
  },

  predictionExpiry(departures) {
    return departures.reduce((next, dep) => Math.min(next, dep.predictionExpiresAt ?? Infinity), Infinity);
  },

  expirePredictions(now) {
    // When the report expires before the trip is due, restore the timetable
    // and its order. Never bring a vehicle back after its predicted departure.
    const rows = [];
    for (const dep of this.board.departures) {
      if (dep.departureAt < now) continue;
      if (!dep.predictionExpiresAt || now < dep.predictionExpiresAt) {
        rows.push(dep);
      } else if (dep.scheduledAt >= now && dep.scheduledClock) {
        rows.push({ ...dep, departureAt: dep.scheduledAt, clock: dep.scheduledClock, predictionExpiresAt: null });
      }
    }
    this.board.departures = rows.sort((a, b) => a.departureAt - b.departureAt);
    this.nextExpiry = this.predictionExpiry(rows);
  },

  refreshTimes(refreshWrapper = false) {
    const now = Date.now();
    // A transient failure must never leave a frozen countdown on screen.
    if (this.board && Math.abs(now - this.board.observedAt) >= 90000) {
      if (this.tickerMessage === this.board.tickerMessage) this.tickerMessage = "";
      this.board = null;
      this.stopName = "";
      refreshWrapper = true;
    }

    if (this.board && now >= this.nextExpiry) this.expirePredictions(now);
    const next = [];
    for (const dep of this.board?.departures ?? []) {
      if (next.length >= this.config.maxEntries) break;
      if (dep.departureAt < now) continue;
      const minutes = Math.floor((dep.departureAt - now) / 60000);
      const time = dep.clock ?? (minutes === 0 ? "<1min" : `${minutes} min`);
      next.push({ ...dep, minutes, time });
    }

    if (this.board?.scheduled) {
      // Only explain estimates while they are actually visible on this board.
      const notice = next.some(d => d.predictionExpiresAt) ? "GTFS_PREDICTIONS" : "SCHEDULE_ONLY";
      if (notice !== this.board.notice) {
        this.board.notice = notice;
        this.board.tickerMessage = this.translate(notice);
        if (this.tickerMessage !== this.board.tickerMessage) refreshWrapper = true;
        this.tickerMessage = this.board.tickerMessage;
      }
    }

    // Avoid rebuilding the table on every tick.
    const rowsChanged = next.length !== this.departures.length || next.some((dep, i) => {
      const current = this.departures[i];
      return dep.route !== current.route || dep.direction !== current.direction ||
        dep.type !== current.type || dep.features !== current.features ||
        dep.departureAt !== current.departureAt || dep.time !== current.time || dep.minutes !== current.minutes;
    });
    this.departures = next;
    if (!refreshWrapper && !rowsChanged) return;

    if (!refreshWrapper && this.tableBody?.isConnected) {
      // A full redraw on a short polling interval would cut off the scrolling message.
      const body = this.createTableBody();
      this.tableBody.replaceWith(body);
      this.tableBody = body;
    } else {
      this.updateDom();
    }
  },

  getDom() {
    const wrapper = document.createElement("div");
    wrapper.className = "wrapper";

    const title = document.createElement("div");
    title.className = "stop-name";
    title.innerText = this.stopName || "—";
    wrapper.appendChild(title);

    const table = document.createElement("table");
    table.className = "MMM-MPKLodz";

    const thead = document.createElement("thead");
    const headerRow = document.createElement("tr");
    const iconAndLineHeader = document.createElement("th");
    iconAndLineHeader.colSpan = 2;
    iconAndLineHeader.innerText = this.translate("LINE");
    headerRow.appendChild(iconAndLineHeader);

    [
      this.translate("DESTINATION"),
      this.translate("DEPARTURE")
    ].forEach(label => {
      const th = document.createElement("th");
      th.innerText = label;
      headerRow.appendChild(th);
    });

    if (this.config.showAmenities) {
      const th = document.createElement("th");
      th.innerText = this.translate("AMENITIES");
      headerRow.appendChild(th);
    }

    thead.appendChild(headerRow);
    table.appendChild(thead);

    this.tableBody = this.createTableBody();
    table.appendChild(this.tableBody);
    wrapper.appendChild(table);

    if (this.tickerMessage) {
      const messageWrapper = document.createElement("div");
      messageWrapper.className = "message";
      const messageSpan = document.createElement("span");
      messageSpan.innerText = this.tickerMessage;
      messageWrapper.appendChild(messageSpan);
      wrapper.appendChild(messageWrapper);
    }

    return wrapper;
  },

  createTableBody() {
    const tbody = document.createElement("tbody");

    this.departures.forEach((dep, index) => {
      const row = document.createElement("tr");

      row.appendChild(this.createIconCell(dep.type));

      const routeCell = document.createElement("td");
      routeCell.className = "route";
      routeCell.innerText = dep.route;
      row.appendChild(routeCell);

      const dirCell = document.createElement("td");
      dirCell.innerText = dep.direction;
      row.appendChild(dirCell);

      const timeCell = document.createElement("td");
      timeCell.className = "time";
      const time = document.createElement("span");
      if (dep.minutes <= this.config.redThreshold) time.className = "red_font blink";
      time.textContent = dep.time;
      timeCell.appendChild(time);
      row.appendChild(timeCell);

      if (this.config.showAmenities) {
        const featCell = document.createElement("td");
        featCell.className = "vehicle-notes";
        featCell.innerHTML = this.getFeatureIcons(dep.features || "");
        row.appendChild(featCell);
      }

      this.applyFadeEffect(row, index, this.departures.length);
      tbody.appendChild(row);
    });

    return tbody;
  },

  createIconCell(type) {
    const cell = document.createElement("td");
    cell.className = "icon";

    if (type === "bus") {
      cell.innerHTML = '<i class="fas fa-bus"></i>';
    } else if (type === "tram") {
      cell.innerHTML = '<i class="fas fa-train-tram"></i>';
    } else {
      cell.innerHTML = '<i class="fas fa-question"></i>';
    }

    return cell;
  },

  getFeatureIcons(features) {
    const icons = {
      "B": "fa-ticket",
      "K": "fa-snowflake",
      "N": "fa-wheelchair",
      "Z": "fa-credit-card",
      "R": "fa-bicycle"
    };
    return features.split("")
      .map(f => icons[f] ? `<i class="fas ${icons[f]}"></i>` : "")
      .join(" ");
  },

  applyFadeEffect(element, index, total) {
    if (this.config.fade && this.config.fadePoint < 1) {
      const start = total * this.config.fadePoint;
      const steps = total - start;
      if (index >= start) {
        const step = index - start;
        element.style.opacity = 1 - (1 / steps) * step;
      }
    }
  }
});
