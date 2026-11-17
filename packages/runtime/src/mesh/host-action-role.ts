/**
 * A phone does not declare a Host Action consumer. A legacy pairing client is
 * the consumer today's desktops already are, unless it says otherwise.
 */
export function clientDeclaresHostActionConsumer(client: {
  mesh?: boolean
  hostActionConsumer?: boolean
}): boolean {
  if (client.hostActionConsumer === true) return true
  if (client.hostActionConsumer === false) return false
  return client.mesh !== true
}
