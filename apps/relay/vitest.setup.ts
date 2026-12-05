Object.assign(globalThis, {
  WebSocketRequestResponsePair: class {
    constructor(public request: string, public response: string) {}
  },
})
