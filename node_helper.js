const NodeHelper = require("node_helper");
const { fetchBoard, stopNumber } = require("./lib/its");

module.exports = NodeHelper.create({
  start() {
    this.pending = new Map();
  },

  async socketNotificationReceived(notification, payload) {
    if (notification !== "GET_DEPARTURES" || !payload?.instanceId || !payload.requestId) return;

    // MagicMirror broadcasts helper notifications to every instance.
    const { instanceId, requestId } = payload;
    try {
      const stopId = stopNumber(payload.stopId);
      if (!this.pending.has(stopId)) {
        const board = fetchBoard(stopId).finally(() => this.pending.delete(stopId));
        this.pending.set(stopId, board);
      }
      const result = await this.pending.get(stopId);
      this.sendSocketNotification("DEPARTURES", { instanceId, requestId, ...result });
    } catch (error) {
      this.sendSocketNotification("DEPARTURES_ERROR", { instanceId, requestId, message: error.message });
    }
  }
});
