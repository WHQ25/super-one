import type { ComponentType } from 'react'

/**
 * Renders an icon component chosen during render. The session-brand resolvers return
 * module-level components, so the element type stays stable across renders; taking it
 * as a prop lets the React Compiler keep compiling the caller.
 */
export function ResolvedIcon<P extends object>({ icon: Icon, ...props }: { icon: ComponentType<P> } & P) {
  return <Icon {...(props as P)} />
}
