Module.register("MMM-MPKLodz", {
  defaults: {
    stopId: "572",
    offlineFallback: false,
    lines: [],
    directions: [],
    updateInterval: 60000,
    layout: "classic",
    scrollMessages: true,
    fade: false,
    fadePoint: 0.25,
    maxEntries: 10,
    redThreshold: 2,
    blink: true,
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
    this.messageObserver?.disconnect();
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
    this.observeMessage();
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
      // Keep the stop heading and notice in place while the countdown changes.
      const body = this.createTableBody();
      this.tableBody.replaceWith(body);
      this.tableBody = body;
    } else {
      this.updateDom();
    }
  },

  makeElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  },

  getDom() {
    const grouped = this.config.layout === "grouped";
    const wrapper = this.makeElement("div", this.config.blink ? "mpk-board mpk-blink" : "mpk-board");
    const title = this.makeElement("div", "stop-name");
    title.append(this.makeElement("span", "", this.stopName || "—"));
    if (this.stopName) {
      title.append(this.makeElement("span", "stop-code", String(this.config.stopId).padStart(4, "0")));
    }
    wrapper.append(title);

    const table = this.makeElement("table", grouped ? "mpk-grouped" : "mpk-classic");
    if (!grouped) {
      const header = this.makeElement("thead");
      const row = this.makeElement("tr");
      row.append(
        this.makeElement("th", "route", this.translate("LINE")),
        this.makeElement("th", "direction", this.translate("DESTINATION")),
        this.makeElement("th", "time", this.translate("DEPARTURE"))
      );
      if (this.config.showAmenities) {
        row.append(this.makeElement("th", "vehicle-notes", this.translate("AMENITIES")));
      }
      header.append(row);
      table.append(header);
    }

    this.tableBody = this.createTableBody();
    table.append(this.tableBody);
    wrapper.append(table);

    this.messageObserver?.disconnect();
    this.messageObserver = null;
    this.messageViewport = null;
    if (this.tickerMessage) {
      const message = this.makeElement("div", "message");
      const text = this.makeElement("span", "", this.tickerMessage);
      message.append(this.makeElement("i", "fas fa-circle-info"));
      if (this.config.scrollMessages && typeof ResizeObserver !== "undefined") {
        this.messageViewport = this.makeElement("span", "message-viewport");
        this.messageViewport.append(text);
        message.append(this.messageViewport);
        this.observeMessage();
      } else {
        message.append(text);
      }
      wrapper.append(message);
    }
    return wrapper;
  },

  observeMessage() {
    const viewport = this.messageViewport;
    if (!viewport) return;
    const text = viewport.firstElementChild;
    // Measure both after insertion. A font change can resize just the text.
    this.messageObserver = new ResizeObserver(() => {
      const width = viewport.clientWidth;
      const overflow = text.offsetWidth - width;
      const scroll = width > 0 && overflow > 0;
      text.classList.toggle("scrolling", scroll);
      if (scroll) {
        text.style.setProperty("--mpk-shift", `-${overflow}px`);
        text.style.setProperty("--mpk-duration", `${Math.max(8, overflow / 20)}s`);
      }
    });
    this.messageObserver.observe(viewport);
    this.messageObserver.observe(text);
  },

  groupDepartures() {
    // The visible list is already filtered, ordered and limited. Map preserves
    // the first departure of each group even when the next trip moves up.
    const groups = new Map();
    for (const dep of this.departures) {
      const key = JSON.stringify([dep.route, dep.direction, dep.type]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(dep);
    }
    return [...groups.values()];
  },

  createTableBody() {
    const body = this.makeElement("tbody");
    const rows = this.config.layout === "grouped"
      ? this.groupDepartures().map(group => this.createGroupedRow(group))
      : this.departures.map(dep => this.createClassicRow(dep));
    rows.forEach((row, index) => {
      this.applyFadeEffect(row, index, rows.length);
      body.append(row);
    });
    return body;
  },

  createClassicRow(dep) {
    const row = this.makeElement("tr");
    const line = this.makeElement("td", "route");
    line.append(this.vehicleIcon(dep.type), this.makeElement("span", "", dep.route));
    const time = this.makeElement("td", "time");
    time.append(this.departureTime(dep));
    row.append(line, this.makeElement("td", "direction", dep.direction), time);
    if (this.config.showAmenities) row.append(this.amenities(dep, "td"));
    return row;
  },

  createGroupedRow(group) {
    const first = group[0];
    const row = this.makeElement("tr");
    const line = this.makeElement("th", "route");
    line.scope = "row";
    line.append(this.makeElement("span", "", first.route));

    const details = this.makeElement("td");
    const direction = this.makeElement("div", "direction");
    direction.append(this.vehicleIcon(first.type), this.makeElement("span", "", first.direction));
    const times = this.makeElement("div", "departures");
    for (const dep of group) {
      const item = this.makeElement("span", "time");
      item.append(this.departureTime(dep));
      if (this.config.showAmenities && dep.features) item.append(this.amenities(dep, "span"));
      times.append(item);
    }
    details.append(direction, times);
    row.append(line, details);
    return row;
  },

  departureTime(dep) {
    const time = this.makeElement("span", dep.minutes <= this.config.redThreshold ? "due" : "");
    if (dep.clock) {
      time.textContent = dep.clock;
    } else {
      time.append(dep.minutes === 0 ? "<1" : String(dep.minutes), this.makeElement("span", "unit", " min"));
    }
    return time;
  },

  vehicleIcon(type) {
    const icon = type === "bus" ? "bus" : type === "tram" ? "train-tram" : "question";
    return this.makeElement("i", "fas fa-" + icon);
  },

  amenities(dep, tag) {
    const icons = {
      B: "ticket", K: "snowflake", N: "wheelchair", Z: "credit-card", R: "bicycle"
    };
    const notes = this.makeElement(tag, "vehicle-notes");
    for (const code of dep.features || "") {
      if (icons[code]) notes.append(this.makeElement("i", "fas fa-" + icons[code]));
    }
    return notes;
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
