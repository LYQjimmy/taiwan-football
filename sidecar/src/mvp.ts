// Protocol 2 requires both source slots. Keep the deployed entry inert until
// a separately approved single-source protocol exists. No HTTP handler.
export default {
  async scheduled() {
    return;
  },
};
