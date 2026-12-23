"use strict";
module.exports = async function* coverageReporter(events) {
  for await (const event of events) {
    if (event.type === "test:coverage") yield `${JSON.stringify(event.data.summary)}\n`;
  }
};
