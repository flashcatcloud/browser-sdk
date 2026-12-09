import { monitor } from './monitor'
import { getGlobalObject } from './getGlobalObject'

export function queueMicrotask(callback: () => void) {
  const nativeImplementation = getGlobalObject().queueMicrotask
  if (typeof nativeImplementation === 'function') {
    nativeImplementation(monitor(callback))
  } else {
    // eslint-disable-next-line @typescript-eslint/no-floating-promises -- the callback is monitored, so it'll never throw
    Promise.resolve().then(monitor(callback))
  }
}
