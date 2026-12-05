import { useState, type Dispatch, type SetStateAction } from "react"

/**
 * Local state seeded from a prop that starts over whenever the prop changes,
 * so a story control can still drive a mock the user is clicking through.
 */
export function usePropState<T>(prop: T): [T, Dispatch<SetStateAction<T>>] {
  const [state, setState] = useState(() => prop)
  const [seen, setSeen] = useState(() => prop)
  if (!Object.is(seen, prop)) {
    setSeen(() => prop)
    setState(() => prop)
  }
  return [state, setState]
}
