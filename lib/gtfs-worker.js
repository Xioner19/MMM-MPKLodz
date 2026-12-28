const { parentPort, workerData } = require("node:worker_threads");
const { importSchedule } = require("./gtfs-import");

importSchedule(workerData.path, workerData.codes, workerData.realtimeCodes).then(index => parentPort.postMessage(index));
