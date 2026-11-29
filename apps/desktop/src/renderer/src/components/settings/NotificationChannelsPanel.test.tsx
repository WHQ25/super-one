/** @vitest-environment jsdom */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_NOTIFICATION_SETTINGS } from '@superone/shared/notifications'
import { NotificationChannelsPanel } from './NotificationChannelsPanel'
import { notificationChannelsFixture, TWILIO_FIXTURE } from './notification-channels-fixture'

describe('notification channels', () => {
  it('sets up Twilio, then sends a test text', async () => {
    const api = notificationChannelsFixture()
    render(<NotificationChannelsPanel api={api} settings={DEFAULT_NOTIFICATION_SETTINGS} onToggle={vi.fn()} />)
    expect(await screen.findByRole('button', { name: 'Send a test on Text message' })).toBeDisabled()
    await userEvent.click(screen.getAllByRole('button', { name: 'Set Up' })[1]!)
    await userEvent.type(screen.getByLabelText('Account SID'), TWILIO_FIXTURE.accountSid)
    await userEvent.type(screen.getByLabelText('Auth Token'), TWILIO_FIXTURE.authToken)
    await userEvent.type(screen.getByLabelText('From (your Twilio number)'), TWILIO_FIXTURE.from)
    await userEvent.type(screen.getByLabelText('To (your phone)'), TWILIO_FIXTURE.to)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findAllByText(`Twilio, to ${TWILIO_FIXTURE.to}`)).toHaveLength(2)
    await userEvent.click(screen.getByRole('button', { name: 'Send a test on Text message' }))
    expect(api.tested).toEqual(['sms'])
  })

  it('shows why a test failed and keeps the call off until switched on', async () => {
    const onToggle = vi.fn()
    const api = notificationChannelsFixture({ config: { twilio: TWILIO_FIXTURE }, testError: 'Twilio answered 401' })
    render(<NotificationChannelsPanel api={api} settings={DEFAULT_NOTIFICATION_SETTINGS} onToggle={onToggle} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Send a test on Phone call' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Twilio answered 401')
    const call = screen.getByRole('switch', { name: 'Phone call' })
    expect(call).not.toBeChecked()
    await userEvent.click(call)
    expect(onToggle).toHaveBeenCalledWith('call', true)
  })
})
