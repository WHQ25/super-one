import { View } from 'react-native'
import { Text } from '../ui/text'
import type { ConfigConfirmField, HarnessId, RemoteSystemInfo, PermissionRequest } from '@superone/shared/agent-types'
import { resolveLegacyHarnessId } from '@superone/shared/acp-brand'
import { blankSecretEffect } from '@superone/shared/config-secret'
import { Disclosure } from './PermissionContent'
import { EditableField, SelectField } from './EditableField'
import { AgentConfigFields } from './AgentConfigFields'
import { NativeMarkdown } from './NativeMarkdown'
import { usePromptStyles } from './styles'
import { useMobileLocale } from '../i18n/context'

export function PermissionEditors({ request, loadSystemInfo, onChange, onValidity }: { request: PermissionRequest; loadSystemInfo?: (harness: HarnessId) => Promise<RemoteSystemInfo>; onChange: (request: PermissionRequest) => void; onValidity: (key: string, valid: boolean) => void }) {
  const styles = usePromptStyles()
  const video = request.videoGenConfirm
  if (video) {
    const params = video.params
    const provider = video.providers.find((item) => item.id === params.provider)
    const patch = (values: Partial<typeof params>) => onChange({ ...request, videoGenConfirm: { ...video, params: { ...params, ...values } } })
    const select = (label: string, key: 'provider' | 'model' | 'aspectRatio' | 'resolution', options: { id: string; label: string }[]) => <SelectField label={label} value={params[key]} options={options} onChange={(value) => {
      const next = key === 'provider' ? video.providers.find((item) => item.id === value) : undefined
      patch(next ? { provider: value, model: next.models[0]?.id ?? '', aspectRatio: next.aspectRatios.includes(params.aspectRatio) ? params.aspectRatio : next.aspectRatios[0] ?? params.aspectRatio, resolution: next.resolutions.includes(params.resolution) ? params.resolution : next.resolutions[0] ?? params.resolution } : { [key]: value })
    }} />
    return <View style={styles.stack}>
      <EditableField field={{ label: 'Prompt', type: 'string' }} value={params.prompt} onChange={(value) => patch({ prompt: String(value) })} />
      {select('Provider', 'provider', video.providers.map((item) => ({ id: item.id, label: item.label })))}
      {select('Model', 'model', provider?.models ?? [])}
      {select('Aspect ratio', 'aspectRatio', (provider?.aspectRatios ?? []).map((id) => ({ id, label: id })))}
      {select('Resolution', 'resolution', (provider?.resolutions ?? []).map((id) => ({ id, label: id })))}
      <EditableField field={{ label: 'Duration (seconds)', type: 'number', min: 1 }} value={params.duration} onChange={(value) => patch({ duration: Number(value) })} />
      <Disclosure title="Advanced settings">
        {(['fps', 'seed'] as const).map((key) => <EditableField key={key} field={{ label: key === 'fps' ? 'Frames per second' : 'Seed', type: 'number', clearable: true }} value={params[key]} onChange={(value) => patch({ [key]: value === null ? undefined : Number(value) })} />)}
        {(['generateAudio', 'watermark', 'cameraFixed'] as const).map((key) => <EditableField key={key} field={{ label: { generateAudio: 'Generate audio', watermark: 'Watermark', cameraFixed: 'Fixed camera' }[key], type: 'boolean' }} value={params[key]} onChange={(value) => patch({ [key]: value === true })} />)}
      </Disclosure>
      {video.referenceImages.length ? <Disclosure title="Reference images" initiallyOpen>{video.referenceImages.map((image) => <View key={image.path} style={styles.tight}><Text style={styles.body}>{image.role.replaceAll('_', ' ')}</Text><Text selectable style={styles.meta}>{image.path}</Text></View>)}</Disclosure> : null}
    </View>
  }
  const config = request.configConfirm
  if (config && config.resource?.operation !== 'delete') {
    const render = (field: ConfigConfirmField, resource: boolean) => <View key={`${resource}/${field.key}`} style={styles.card}>
      <Text style={styles.meta}>Current: {field.secret ? field.currentValue ? '••••••••' : 'None' : typeof field.currentValue === 'object' ? JSON.stringify(field.currentValue) : String(field.currentValue ?? 'Default')}</Text>
      <EditableField field={field} value={field.proposedValue} onValidity={(valid) => onValidity(field.key, valid)} onChange={(proposedValue) => {
        const replace = (item: ConfigConfirmField) => item.key === field.key ? { ...item, proposedValue } : item
        onChange({ ...request, configConfirm: { ...config, ...(resource && config.resource ? { resource: { ...config.resource, fields: config.resource.fields.map(replace) } } : { fields: config.fields?.map(replace) }) } })
      }} />
      {field.secret ? <SecretHint operation={config.resource?.operation} value={field.proposedValue} /> : null}
    </View>
    return <View style={styles.stack}>{config.fields?.map((field) => render(field, false))}{config.resource?.fields.map((field) => render(field, true))}</View>
  }
  // `session_agents_confirm` never reaches the sheet: it opens the collab-request page.
  const automation = request.automationConfirm
  if (automation && automation.operation !== 'delete') {
    const agent = automation.changes?.find((change) => change.field === 'agent')?.agentTo ?? automation.items[0]?.agent
    return <View style={styles.stack}>
      {automation.changes?.map((change, index) => <View key={index} style={styles.card}><Text style={styles.label}>{change.field}</Text><Text style={styles.meta}>{change.from ?? 'Default'} → {change.to ?? 'Default'}</Text></View>)}
      {automation.items.map((item, index) => <View key={item.id ?? index} style={styles.card}><Text style={styles.title}>{item.name}</Text><Text style={styles.meta}>{item.scheduleSummary}</Text>{item.prompt || item.promptPreview ? <Disclosure title="Task"><NativeMarkdown content={item.prompt || item.promptPreview || ''} /></Disclosure> : null}</View>)}
      {automation.items[0]?.enabled !== undefined ? <EditableField field={{ label: 'Enabled', type: 'boolean' }} value={automation.items[0].enabled} onChange={(enabled) => onChange({ ...request, automationConfirm: { ...automation, items: automation.items.map((item, index) => index === 0 ? { ...item, enabled: enabled === true } : item) } })} /> : null}
      {agent ? <AgentConfigFields loadSystemInfo={loadSystemInfo} harness={agent.type === 'acp' ? (resolveLegacyHarnessId('acp', { acpAgentId: agent.acpAgentId }) ?? 'acp-grok') : agent.type} config={agent} onChange={(patch) => {
        const nextAgent = { ...agent, ...patch }
        onChange({ ...request, automationConfirm: { ...automation, items: automation.items.map((item, index) => index === 0 ? { ...item, agent: nextAgent } : item), changes: automation.changes?.map((change) => change.field === 'agent' ? { ...change, agentTo: nextAgent } : change) } })
      }} /> : null}
    </View>
  }
  return null
}

function SecretHint({ operation, value }: { operation?: 'create' | 'update' | 'delete'; value: unknown }) {
  const styles = usePromptStyles()
  const { t } = useMobileLocale()
  const blankEffect = blankSecretEffect(operation, value)
  return <View style={styles.tight}>
    <Text style={styles.meta}>{t('The agent never sees the full value you enter here.')}</Text>
    {blankEffect === 'saved-without' ? <Text style={styles.warningText}>{t('Empty: this will be saved without a key.')}</Text> : null}
    {blankEffect === 'kept' ? <Text style={styles.meta}>{t('Leave empty to keep the current key.')}</Text> : null}
  </View>
}
