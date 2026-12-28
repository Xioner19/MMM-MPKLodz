const NodeHelper = require("node_helper");
const BoardStore = require("./lib/board-store");

module.exports = NodeHelper.create({
  start() {
    this.boards = new BoardStore();
  },

  async socketNotificationReceived(notification, payload) {
    if (notification !== "GET_DEPARTURES" || !payload?.instanceId || !payload.requestId) return;

    // MagicMirror broadcasts helper notifications to every instance.
    const { instanceId, requestId } = payload;
    try {
      const result = await this.boards.get(payload.stopId);
      this.sendSocketNotification("DEPARTURES", { instanceId, requestId, ...result });
    } catch (error) {
      this.sendSocketNotification("DEPARTURES_ERROR", { instanceId, requestId, message: error.message });
    }
  }
});
