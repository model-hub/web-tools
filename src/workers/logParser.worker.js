/* eslint-env worker */
import { parseLogText } from '../assets/js/logParser'

self.onmessage = ({ data }) => {
  const { requestId, text } = data

  try {
    const result = parseLogText(text)
    self.postMessage({ requestId, ok: true, ...result })
  } catch (error) {
    self.postMessage({
      requestId,
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    })
  }
}
