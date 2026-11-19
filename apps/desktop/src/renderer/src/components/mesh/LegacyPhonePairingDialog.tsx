import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { PairingCodeConfirm } from '../PairingCodeConfirm'
import { PairingDialog } from '../PairingDialog'
import { PairingQrPanel } from '../PairingQrPanel'

type LegacyPhonePairingStep = 'idle' | 'waiting_scan' | 'waiting_code'

export function useLegacyPhonePairing(opts: {
  deviceId: string
  onPaired: () => void
}) {
  const { t } = useTranslation()
  const [step, setStep] = useState<LegacyPhonePairingStep>('idle')
  const [qrValue, setQrValue] = useState('')
  const [deviceName, setDeviceName] = useState('')
  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState('')
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    const unsubCode = window.app.onPairingCodeReceived(({ deviceName: name }) => {
      setDeviceName(name)
      setStep('waiting_code')
    })
    const unsubExpired = window.app.onPairingExpired(() => {
      setStep('idle')
      setQrValue('')
      setCode('')
      setDeviceName('')
      toast.error(t('resources.remote.sessionExpired'))
    })
    const unsubAlready = window.app.onPairingAlreadyPaired(({ deviceName: name }) => {
      setStep('idle')
      setQrValue('')
      setCode('')
      setDeviceName('')
      toast.warning(t('resources.remote.alreadyPaired', { name }))
    })
    return () => {
      unsubCode()
      unsubExpired()
      unsubAlready()
    }
  }, [t])

  const start = async () => {
    setCodeError('')
    const { channelId, tempKeyHex, relayUrl } = await window.app.startPairing()
    setQrValue(`superone://pair?channel=${channelId}&key=${tempKeyHex}&deviceId=${opts.deviceId}&relay=${encodeURIComponent(relayUrl)}`)
    setStep('waiting_scan')
  }

  const confirm = async () => {
    if (code.length !== 6) {
      setCodeError(t('resources.remote.stepCode'))
      return
    }
    setConfirming(true)
    setCodeError('')
    try {
      await window.app.confirmPairing(code, deviceName)
      setStep('idle')
      setQrValue('')
      setCode('')
      setDeviceName('')
      opts.onPaired()
    } catch {
      setCodeError(t('resources.remote.codeError'))
    } finally {
      setConfirming(false)
    }
  }

  const cancel = async () => {
    await window.app.cancelPairing()
    setStep('idle')
    setQrValue('')
    setCode('')
    setDeviceName('')
    setCodeError('')
  }

  return {
    step,
    qrValue,
    deviceName,
    setDeviceName,
    code,
    setCode,
    codeError,
    confirming,
    start,
    confirm,
    cancel,
  }
}

export function LegacyPhonePairingDialog(props: {
  pairing: ReturnType<typeof useLegacyPhonePairing>
}) {
  const { t } = useTranslation()
  const { pairing } = props
  return (
    <PairingDialog
      open={pairing.step !== 'idle'}
      onOpenChange={(open) => { if (!open) void pairing.cancel() }}
      title={t('resources.remote.pairNewPhone')}
      description={t('resources.remote.stepScan')}
    >
      {pairing.step === 'waiting_scan' ? (
        <PairingQrPanel
          hint={t('resources.remote.stepScan')}
          value={pairing.qrValue}
          onCancel={() => void pairing.cancel()}
        />
      ) : (
        <PairingCodeConfirm
          deviceName={pairing.deviceName}
          onDeviceNameChange={pairing.setDeviceName}
          code={pairing.code}
          onCodeChange={pairing.setCode}
          error={pairing.codeError}
          confirming={pairing.confirming}
          onConfirm={() => void pairing.confirm()}
          onCancel={() => void pairing.cancel()}
        />
      )}
    </PairingDialog>
  )
}
