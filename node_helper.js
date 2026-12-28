const NodeHelper = require("node_helper");
const BoardStore = require("./lib/board-store");
const ScheduleCache = require("./lib/schedule-cache");

module.exports = NodeHelper.create({
  async start() {
    this.boards = new BoardStore();
    this.schedules = ScheduleCache.forModules(globalThis.config?.modules ?? []);
    await this.schedules?.start();
  },

  async departures({ stopId, offlineFallback }) {
    const schedules = [true, "realtime"].includes(offlineFallback) && this.schedules;
    if (!schedules) return this.boards.get(stopId);

    schedules.refresh();
    try {
      const board = await this.boards.get(stopId);
      if (Math.abs(Date.now() - board.observedAt) > 90000) throw new Error("Stale ITS response");
      return board;
    } catch (error) {
      const timetable = await schedules.get(stopId, offlineFallback);
      if (timetable) return timetable;
      throw error;
    }
  },

  async socketNotificationReceived(notification, payload) {
    if (notification !== "GET_DEPARTURES" || !payload?.instanceId || !payload.requestId) return;

    // MagicMirror broadcasts helper notifications to every instance.
    const { instanceId, requestId } = payload;
    try {
      const result = await this.departures(payload);
      this.sendSocketNotification("DEPARTURES", { instanceId, requestId, ...result });
    } catch (error) {
      this.sendSocketNotification("DEPARTURES_ERROR", { instanceId, requestId, message: error.message });
    }
  }
});
