Module.register("MMM-MPKLodz", {
  defaults: {
    stopId: "572",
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
    this.resume();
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
    this.refreshTimes();
    this.fetchDepartures();
    this.timer = setInterval(() => this.fetchDepartures(), 60000);
    this.clockTimer = setInterval(() => this.refreshTimes(), 1000);
  },

  fetchDepartures() {
    this.requestId = `${Date.now()}-${++this.sequence}`;
    this.sendSocketNotification("GET_DEPARTURES", {
      instanceId: this.identifier,
      requestId: this.requestId,
      stopId: this.config.stopId
    });
  },

  socketNotificationReceived(notification, payload) {
    if (!this.requestId || payload?.instanceId !== this.identifier ||
        payload.requestId !== this.requestId) return;

    if (notification === "DEPARTURES") {
      this.board = payload;
      this.stopName = payload.stopName;
      this.tickerMessage = payload.tickerMessage;
    } else if (notification === "DEPARTURES_ERROR") {
      this.tickerMessage = `Error: ${payload.message}`;
    } else {
      return;
    }
    this.requestId = null;
    this.refreshTimes(true);
  },

  refreshTimes(force = false) {
    const now = Date.now();
    // A transient failure must never leave a frozen countdown on screen.
    if (this.board && now - this.board.observedAt > 90000) {
      if (this.tickerMessage === this.board.tickerMessage) this.tickerMessage = "";
      this.board = null;
      this.stopName = "";
      force = true;
    }

    const next = (this.board?.departures ?? [])
      .filter(dep => dep.departureAt >= now)
      .slice(0, this.config.maxEntries)
      .map(dep => {
        const minutes = Math.floor((dep.departureAt - now) / 60000);
        const time = dep.clock ?? (minutes === 0 ? "<1min" : `${minutes} min`);
        return { ...dep, minutes, time };
      });

    // Avoid rebuilding the table on every tick.
    if (force || next.length !== this.departures.length || next.some((dep, i) =>
      dep.departureAt !== this.departures[i].departureAt || dep.minutes !== this.departures[i].minutes
    )) {
      this.departures = next;
      if (!force && this.tableBody?.isConnected) {
        // Updating the entire module on each tick would restart the scrolling message.
        const body = this.createTableBody();
        this.tableBody.replaceWith(body);
        this.tableBody = body;
      } else {
        this.updateDom();
      }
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
