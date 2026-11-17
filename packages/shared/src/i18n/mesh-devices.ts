export interface MeshDevicesMessages {
  title: string
  roster: {
    empty: string
    one: string
    entry: string
    connect: string
    throughEntry: string
    lacks: string
  }
  kind: { desktop: string; node: string; phone: string }
  presence: {
    online: string
    offline: string
    needsUpgrade: string
    suspended: string
    noAccess: string
  }
  grants: {
    title: string
    fullTrust: string
    narrowed: string
    passedOn: string
    writtenBy: string
    origin: string
    path: string
    copyFrom: string
    scope: string
  }
  admin: {
    remove: string
    handover: string
    admitted: string
    removed: string
    confirmed: string
    pending: string
    from: string
    to: string
  }
  workspace: { title: string; online: string; offline: string; mixed: string }
  picker: { title: string }
  denied: { title: string }
  activity: { title: string; direct: string; reported: string }
  dictation: { title: string; thisDevice: string; unavailable: string }
  admission: {
    create: string
    join: string
    offer: string
    confirm: string
    ownerLoss: string
    error: string
    expiredCode: string
    code: string
  }
  toolFile: {
    title: string
    device: string
    deferred: string
    stopped: string
    retryRequired: string
  }
  actions?: {
    leave: string
    removeDevice: string
    revokeGrant: string
  }
}

export const meshDevicesEn: MeshDevicesMessages = {
  title: 'Devices',
  roster: {
    empty: 'No devices in this mesh.',
    one: '1 device',
    entry: 'Entry',
    connect: 'Connect to This Device',
    throughEntry: 'Reached through the entry',
    lacks: 'A node entry does not serve desktop pairing, voice, or the composer.',
  },
  kind: { desktop: 'Desktop', node: 'Node', phone: 'Phone' },
  presence: {
    online: 'Online',
    offline: 'Offline',
    needsUpgrade: 'Needs Upgrade',
    suspended: 'Suspended',
    noAccess: 'No Access',
  },
  grants: {
    title: 'Grants',
    fullTrust: 'Full Trust',
    narrowed: 'Narrowed',
    passedOn: 'Passed On',
    writtenBy: 'Written by',
    origin: 'Origin',
    path: 'Path',
    copyFrom: 'Copy Grants From',
    scope: 'Scope',
  },
  admin: {
    remove: 'Remove Admin',
    handover: 'Hand Over Ownership',
    admitted: 'Admitted',
    removed: 'Removed',
    confirmed: 'Confirmed the removal',
    pending: 'Waiting for confirmation',
    from: 'From',
    to: 'To',
  },
  workspace: { title: 'Workspace', online: 'Online', offline: 'Offline', mixed: 'Some devices offline' },
  picker: { title: 'Choose a Device' },
  denied: { title: 'Not available' },
  activity: { title: 'Activity', direct: 'Called by', reported: 'Reported chain' },
  dictation: { title: 'Dictation', thisDevice: 'This Device', unavailable: 'Unavailable' },
  admission: {
    create: 'Create a Mesh',
    join: 'Join a Mesh',
    offer: 'Offer Membership',
    confirm: 'Confirm the Code',
    ownerLoss: 'This device becomes the owner. There is no recovery key, so losing this device loses the mesh.',
    error: 'Could not finish.',
    expiredCode: 'This confirmation code has expired.',
    code: 'Code',
  },
  toolFile: {
    title: 'Files',
    device: 'Device',
    deferred: 'Deferred',
    stopped: 'Stopped',
    retryRequired: 'Retry required',
  },
  actions: {
    leave: 'Leave Mesh',
    removeDevice: 'Remove',
    revokeGrant: 'Revoke',
  },
}

export const meshDevicesZh: MeshDevicesMessages = {
  title: '设备',
  roster: {
    empty: '当前设备网格中还没有设备。',
    one: '1 台设备',
    entry: '入口',
    connect: '连接到这台设备',
    throughEntry: '通过入口可达',
    lacks: '节点作为入口时，不提供桌面配对、语音和消息输入框。',
  },
  kind: { desktop: '桌面', node: '节点', phone: '手机' },
  presence: {
    online: '在线',
    offline: '离线',
    needsUpgrade: '需要升级',
    suspended: '已暂停',
    noAccess: '没有访问权',
  },
  grants: {
    title: '授权',
    fullTrust: '完全信任',
    narrowed: '已收窄',
    passedOn: '传递而来',
    writtenBy: '写入者',
    origin: '来源',
    path: '路径',
    copyFrom: '从这里复制授权',
    scope: '范围',
  },
  admin: {
    remove: '移除管理员',
    handover: '移交所有权',
    admitted: '准入的设备',
    removed: '移除的设备',
    confirmed: '已确认移除',
    pending: '还在等待确认',
    from: '从',
    to: '到',
  },
  workspace: { title: '工作区', online: '在线', offline: '离线', mixed: '有设备离线' },
  picker: { title: '选择设备' },
  denied: { title: '不可用' },
  activity: { title: '活动', direct: '直接调用', reported: '对方报告的链路' },
  dictation: { title: '听写', thisDevice: '这台设备', unavailable: '不可用' },
  admission: {
    create: '创建设备网格',
    join: '加入设备网格',
    offer: '邀请加入',
    confirm: '确认配对码',
    ownerLoss: '这台设备将成为所有者。设备网格没有恢复密钥，丢失这台设备将无法恢复该设备网格。',
    error: '未能完成操作。',
    expiredCode: '确认码已过期。',
    code: '确认码',
  },
  toolFile: {
    title: '文件',
    device: '设备',
    deferred: '延后上传',
    stopped: '已停止',
    retryRequired: '需要重试',
  },
  actions: {
    leave: '退出设备网格',
    removeDevice: '移除',
    revokeGrant: '撤销',
  },
}
