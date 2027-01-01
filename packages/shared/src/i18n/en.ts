import type { BotBehaviorEvent } from '../bot-events'
import { layoutControlEn, type LayoutControlMessages } from './layout-control'
import { interactionMemoryEn } from './interaction-memory'
import { mediaComposerEn } from './media-composer'
import { harnessCliInstallEn, type HarnessCliInstallMessages } from './harness-cli-install'
import { meshDevicesEn, type MeshDevicesMessages } from './mesh-devices'
/**
 * One device-setup dialog's worth of copy.
 *
 * `body` is newline-separated steps rather than an array so a translator sees the
 * whole instruction as one string and can re-order or merge its sentences — several
 * of these read very differently once the grammar changes.
 */
type SetupAdvice = {
  title: string
  body: string
  /** The one primary button. Every path has exactly one place to send the user. */
  action: string
}

export type Messages = {
  mediaComposer: typeof mediaComposerEn
  meshDevices: MeshDevicesMessages
  grokAuth: {
    title: string
    signedOut: string
    signedIn: string
    signedOutHint: string
    signIn: string
    refresh: string
    checking: string
    starting: string
    waiting: string
    openBrowser: string
    cancel: string
    haveCode: string
    codeLabel: string
    submit: string
    verifying: string
    failed: string
    retry: string
    unavailable: string
    installHint: string
    apiKey: string
    browserError: string
    unknownError: string
  }
  antigravityAuth: {
    title: string
    multiDescription: string
    cliAccountLabel: string
    defaultAccount: string
    setDefault: string
    addAccount: string
    createAccount: string
    configureAccount: string
    removeAccount: string
    accountLabel: string
    accountLabelPlaceholder: string
    methodLabel: string
    methods: {
      oauthPersonal: string
      oauthBusiness: string
      geminiApiKey: string
      agentPlatform: string
    }
    signedOut: string
    signedIn: string
    signIn: string
    signOut: string
    refresh: string
    starting: string
    waiting: string
    openBrowser: string
    cancel: string
    codeLabel: string
    codePlaceholder: string
    haveCallback: string
    callbackLabel: string
    callbackPlaceholder: string
    submitCallback: string
    verifying: string
    failed: string
    apiKeyLabel: string
    apiKeyPlaceholder: string
    apiKeySaved: string
    clearApiKey: string
    gcpProjectLabel: string
    gcpProjectPlaceholder: string
    gcpLocationLabel: string
    gcpLocationPlaceholder: string
    saveConfig: string
    configSaved: string
    browserError: string
    unknownError: string
  }
  activity: {
    launcher: {
      browser: string
      terminal: string
      device: string
      botHome: string
      botSettings: string
      roomHome: string
    }
    tabs: {
      summary: string
      terminal_one: string
      terminal_other: string
      browser_one: string
      browser_other: string
      device_one: string
      device_other: string
      file_one: string
      file_other: string
      miniapp_one: string
      miniapp_other: string
      trajectory_one: string
      trajectory_other: string
      sideChat_one: string
      sideChat_other: string
      toolPreview_one: string
      toolPreview_other: string
      mcpApp_one: string
      mcpApp_other: string
      modPane_one: string
      modPane_other: string
      other_one: string
      other_other: string
      hint: {
        terminal: string
        browser: string
        device: string
        file: string
        miniapp: string
        trajectory: string
        sideChat: string
        toolPreview: string
        mcpApp: string
        modPane: string
        other: string
      }
    }
    miniAppDevServer: string
    toolPreview: {
      title: string
      empty: string
      phase: { intercept: string; result: string; standalone: string }
      running: string
      width: string
      eventsTitle: string
      eventsHint: string
      event: { submit: string; cancel: string; close: string }
    }
    device: {
      title: string
      refresh: string
      checking: string
      unsupportedTitle: string
      unsupportedDetail: string
      waitingForFrame: string
      home: string
      back: string
      appSwitch: string
      lock: string
      volumeDown: string
      volumeUp: string
      rotateLeft: string
      rotateRight: string
      hingeAngle: string
      fold: string
      tent: string
      unfold: string
      laptop: string
      viewMode: string
      resetView: string
      modelFailed: string
      showSoftwareKeyboard: string
      hideSoftwareKeyboard: string
      keyboardInput: string
      detach: string
      terminate: string
      environment: {
        title: string
        refresh: string
        bodyColor: string
        appearance: string
        light: string
        dark: string
        textSize: string
        textSizeExtraSmall: string
        textSizeSmall: string
        textSizeMedium: string
        textSizeDefault: string
        textSizeLarge: string
        textSizeExtraLarge: string
        textSizeExtraExtraLarge: string
        textSizeAccessibilityMedium: string
        textSizeAccessibilityLarge: string
        textSizeAccessibilityExtraLarge: string
        textSizeAccessibilityExtraExtraLarge: string
        textSizeAccessibilityExtraExtraExtraLarge: string
        unknown: string
        location: string
        latitude: string
        longitude: string
        setLocation: string
        clearLocation: string
        locationUnreadable: string
        posture: string
        postureUnreadable: string
        applied: string
      }
      /** Standing "agents may drive this device" answer, toggled from the picker menu. */
      allowControl: string
      detached: string
      terminated: string
      screenshot: string
      recordStart: string
      recordStop: string
      recording: string
      captureSaved: string
      showInFinder: string
      preview: {
        title: string
        resolution: string
        frameRate: string
        native: string
        unlimited: string
        captureNote: string
      }
      picker: {
        placeholder: string
        launch: string
        attach: string
        running: string
        recent: string
        busy: string
        empty: string
        launching: string
        stepModel: string
        stepVersion: string
        create: string
        createName: string
        createConfirm: string
        creating: string
        createEmpty: string
        cancel: string
      }
      /**
       * Getting a device onto this machine at all.
       *
       * Grouped by kind and then by what is missing, because the advice genuinely
       * differs: a machine with no Android SDK and one with adb-but-no-emulator need
       * opposite instructions, and a single "install Android Studio" for both would
       * be wrong half the time.
       */
      setup: {
        add: string
        iosSimulator: {
          label: string
          xcodeMissing: SetupAdvice
        }
        androidEmulator: {
          label: string
          ready: SetupAdvice
          sdkMissing: SetupAdvice
          emulatorMissing: SetupAdvice
        }
        androidPhone: {
          label: string
          ready: SetupAdvice
          sdkMissing: SetupAdvice
        }
        iphoneMirroring: {
          label: string
          ready: SetupAdvice
          tooOld: SetupAdvice
        }
      }
    }
  }
  chatDshPreset: {
    label: string
    locked: string
    presets: {
      standard: { name: string; description: string }
      ptc: { name: string; description: string }
      minimal: { name: string; description: string }
      cordis: { name: string; description: string }
    }
  }
  chatModelSelector: {
    model: string
    models: string
    effort: string
    provider: string
    defaultProvider: string
    searchPlaceholder: string
    searchTooltip: string
    closeSearch: string
    refreshModels: string
    noModelsFound: string
    noModels: string
    handOffTo: string
    handOffToDescription: string
    handOffToCurrent: string
    handOffToBusy: string
    handOffToContinued: string
  }
  sideChat: {
    title: string
    ephemeralNotice: string
    commandDesc: string
    openingToast: string
    unavailable: string
    closeConfirm: { title: string; body: string; action: string; dontAsk: string }
    replaceConfirm: { title: string; body: string; action: string }
  }
  swarmBoard: {
    title: string
    live: string
    idle: string
    emptyTitle: string
    emptyHint: string
    tabs: {
      overview: string
      board: string
      members: string
      graph: string
    }
    overview: {
      goal: string
      tasksDone: string
      threads: string
      done: string
      inProgress: string
      theTeam: string
      coordinator: string
      all: string
    }
    board: {
      searchPlaceholder: string
      allSenders: string
      latest: string
      newDivider: string
      noMessages: string
    }
    members: {
      searchPlaceholder: string
      active: string
      standingBy: string
      killed: string
      coordinator: string
      working: string
      waiting: string
    }
    graph: {
      hive: string
      mentions: string
      other: string
      tasksDoneLegend: string
      messageSentLegend: string
      waitingOnLegend: string
      postsOver: string
    }
  }
  trajectory: {
    title: string
    toolbarAria: string
    search: string
    searchPlaceholder: string
    refresh: string
    noMatches: string
    expandTurns: string
    collapseTurns: string
    expandCalls: string
    collapseCalls: string
    turn: string
    turnCounts: string
    betweenTurns: string
    loadEarlier: string
    recordRange: string
    timeline: string
    resetZoom: string
    segmentAria: string
    segment: { time: string; turn: string; request: string }
    segmentCount: { turn: string; request: string }
    segmentRange: { turn: string; request: string }
    decode: string
    clearRange: string
    export: string
    exportJson: string
    exportMarkdown: string
    request: string
    requestCount: string
    tokenTotals: string
    notice: {
      loadingTitle: string
      loadingDetail: string
      absentTitle: string
      absentDetail: string
      emptyTitle: string
      emptyDetail: string
      errorTitle: string
      errorDetail: string
      retry: string
    }
    kind: {
      system: string
      user: string
      context: string
      message: string
      tool: string
      compacted: string
      approval: string
      preset: string
    }
    inspector: {
      changes: string
      prompt: string
      tools: string
      content: string
      sections: string
      source: string
      text: string
      thinking: string
      metrics: string
      arguments: string
      result: string
      schema: string
      summary: string
      noChanges: string
      configChanged: string
      toolsChanged: string
      toolsAdded: string
      toolsRemoved: string
      toolsRetitled: string
      promptChanged: string
      noPrompt: string
      noTools: string
      noContent: string
      noSchema: string
      stillRunning: string
      truncated: string
      producer: string
      form: string
      notice: string
      provider: string
      model: string
      ttft: string
      duration: string
      input: string
      output: string
      cacheRead: string
      cacheWrite: string
      reasoning: string
      trigger: string
      preTokens: string
      postTokens: string
      toolName: string
      callId: string
      reason: string
      outcome: string
      purpose: string
      route: string
      contextWindow: string
      preset: string
      images: string
      options: string
      effort: string
      temperature: string
      maxTokens: string
      stop: string
      adapterDefault: string
      noHeader: string
      loadFull: string
      fullUnavailable: string
      imageUnavailable: string
      jumpToResult: string
      inspectRequest: string
    }
  }
  common: {
    cancel: string
    signInAgain: string
    confirm: string
    create: string
    save: string
    saving: string
    delete: string
    close: string
    loading: string
    systemDefault: string
    back: string
    retry: string
    refresh: string
    continue: string
    next: string
    terminal: string
    edit: string
    add: string
  }
  bots: {
    row: {
      main: string
      sandboxStarting: string
      opening: string
      sandboxProblem: string
      unread: string
      openFailed: string
      threadOpenFailed: string
      workSessions: string
    }
    state: {
      idle: string
      working: string
      waiting: string
      paused: string
      harnessDisabled: string
    }
    actions: {
      menuLabel: string
      newBot: string
      newRoom: string
      importBot: string
    }
    create: {
      title: string
      stepProgress: string
      steps: {
        identity: string
        runtime: string
        computer: string
      }
      identityHint: string
      nameLabel: string
      namePlaceholder: string
      nameDuplicate: string
      avatarLabel: string
      runtimeHint: string
      runtimeField: string
      runtimeLoading: string
      runtimeEmpty: string
      computerHint: string
      computerOptions: {
        hostDescription: string
        sandboxDescription: string
        sandboxGuiDescription: string
        remoteSection: string
        remoteEmpty: string
      }
      remoteRuntimeIncompatible: string
      back: string
      next: string
      submit: string
    }
    sidebar: {
      searchPlaceholder: string
      clearSearch: string
      searchContacts: string
      searchMessages: string
      searchEmpty: string
      roomsSection: string
      switchWorkspace: string
      workspaceTitle: string
    }
    panel: {
      notFound: string
      sharedUserNote: string
      settings: string
      settingsTabTitle: string
    }
    empty: {
      greeting: string
      hint: string
    }
    home: {
      intro: string
      sessionsTitle: string
      sessionsEmpty: string
      backToHome: string
      threadStartFailed: string
      resetRouter: string
      resetRouterDone: string
    }
    filesTree: {
      profile: string
      shared: string
      memory: string
      behaviors: string
      actions: string
      programs: string
      skills: string
      projects: string
      emptyProfile: string
      emptyMemory: string
      emptyBehaviors: string
      emptyActions: string
      emptyPrograms: string
      emptySkills: string
      showRaw: string
      showFriendly: string
    }
    slash: {
      newDesc: string
      homeDesc: string
      settingsDesc: string
      pauseDesc: string
      resumeDesc: string
      compactDesc: string
      learnDesc: string
      learnStarted: string
      learnUpdated: string
      learnNoChanges: string
      learnSkipped: string
      learnFailed: string
      skillDesc: string
      paused: string
      pausedStopped_one: string
      pausedStopped_other: string
      resumed: string
    }
    chat: {
      thinking: string
      workingWith: string
      activity: {
        thinking: string
        working: string
        draftingReply: string
        compacting: string
        retrying: string
        readingFile: string
        readingFiles: string
        readingCode: string
        editingFile: string
        editingCode: string
        searchingFor: string
        searchingCode: string
        runningTests: string
        checkingBuild: string
        checkingChanges: string
        installingDeps: string
        runningCommand: string
        browsingSite: string
        browsingWeb: string
        searchingWebFor: string
        searchingWeb: string
        usingApp: string
        usingComputer: string
        usingDevice: string
        usingDeviceGeneric: string
        delegatingWork: string
        checkingProgress: string
        usingTool: string
        parallelSummary: string
        singleSummary: string
        expandLabel: string
        collapseLabel: string
        openSession: string
      }
      addReaction: string
      reactionHint: string
      moreEmojis: string
      searchEmojis: string
      noEmojis: string
      reactedYou: string
      reactionLabels: {
        good: string
        great: string
        perfect: string
        off: string
        unsatisfied: string
        wrong: string
      }
    }
    forward: {
      select: string
      selectedCount: string
      forward: string
      cancel: string
      title: string
      searchPlaceholder: string
      botsSection: string
      roomsSection: string
      emptyTargets: string
      notePlaceholder: string
      send: string
      sent: string
      you: string
    }
    session: {
      maximize: string
      restoreToBot: string
    }
  }
  rooms: {
    empty: string
    replying: string
    waitingForUser: string
    noMention: string
    needsMembers: string
    notice: {
      busy: string
      failed: string
    }
    loadFailed: string
    formerMember: string
    newMessages_one: string
    newMessages_other: string
    jumpToLatest: string
    offline: string
    offlineHint: string
    mentionAllHint: string
    forwardedFrom: string
    composerPlaceholder: string
    send: string
    stop: string
    members: string
    close: string
    active: string
    actions: string
    edit: string
    delete: string
    home: {
      title: string
      notFound: string
      memberCount_one: string
      memberCount_other: string
      manageTitle: string
    }
  }
  sidebar: {
    rooms: string
    bots: string
    newSession: string
    tabs: {
      sessions: string
      files: string
    }
    pinned: string
    settled: string
    offlineEnvironments: string
    drafts: {
      title: string
      untitled: string
      justNow: string
      minutesAgo: string
      hoursAgo: string
      daysAgo: string
      pendingSync: string
      pendingSyncHint: string
    }
    scheduledFor: string
    projects: string
    /** Leaves focus and shows the full list again. */
    focusExit: string
    /** Hover label for the level menu on the focus bar. */
    focusLevels: string
    /** Title of the sibling menu when an environment is focused. */
    focusSwitchEnvironment: string
    /** Title of the sibling menu when a parent session is focused. */
    focusSwitchSession: string
    /** Title of the sibling menu when a file-tree folder is focused. */
    focusSwitchFolder: string
    /** Accessible name for the control that returns to a named parent. Tooltip only when no level menu is open. */
    parentFolder: string
    /** Hover label for the file-tree control that creates a file or a folder. */
    newEntry: string
    focusChildrenLoadFailed: string
    thisMac: string
    thisPc: string
    hostDisconnected: string
    hostConnectHint: string
    hostConnectFailed: string
    hostDisconnectFailed: string
    hostUpgrading: string
    hostUpgraded: string
    hostUpgradeFailed: string
    hostOutdatedManual: string
    hostDesktopUpdating: string
    hostDesktopUpdated: string
    groupBy: {
      label: string
      project: string
      environment: string
    }
    hover: {
      worktree: string
      offline: string
      needsUpgrade: string
      upgrading: string
    }
    environmentSection: {
      empty: string
      noSessions: string
      loadFailed: string
    }
    sessionOffline: string
    botSource: string
    actionTarget: string
    addProject: {
      title: string
      description: string
      stepTitle: {
        source: string
        browse: string
        github: string
        url: string
        destination: string
      }
      sources: {
        title: string
        searchPlaceholder: string
        local: { label: string; hint: string }
        github: { label: string; hint: string }
        url: { label: string; hint: string }
      }
      pathPlaceholderLocal: string
      pathPlaceholderRemote: string
      repoPlaceholderGithub: string
      repoPlaceholderUrl: string
      destinationPlaceholder: string
      repository: string
      repoInvalidGithub: string
      repoInvalidUrl: string
      githubRepos: string
      githubYourRepos: string
      githubSearchResults: string
      githubSearching: string
      githubNoRepos: string
      githubNeedCli: string
      githubPrivate: string
      clonesInto: string
      cloningInto: string
      cloning: string
      runInBackground: string
      cloneCompleted: string
      cloneFailed: string
      /** Fixed-height hint when submit will mkdir the typed path (or parent). */
      willCreateDirectory: string
      /** Section header for the create-missing-path candidate group. */
      createSection: string
      /** Hint on the create-missing-path candidate row. */
      createDirectory: string
      /** Destination-step checkbox: remember this parent for future clones. */
      saveAsDefaultClonePath: string
      /** Destination-step checkbox: git clone --depth=1. */
      shallowClone: string
      pathRequired: string
      /** Clone failed because `<parent>/<repo>` is already on disk. */
      destinationExists: string
      destinationProjectExists: string
      destinationSameRepoExists: string
      destinationConflict: string
      browse: string
      /** Prefix for the native folder-picker control: "Browse with" + OS icon. */
      browseWith: string
      browseWithFinder: string
      browseWithExplorer: string
      directories: string
      noDirectories: string
      actions: {
        select: string
        continue: string
        add: string
        clone: string
        open: string
        create: string
      }
      hintTab: string
      hintNav: string
      hintBack: string
      hintCancel: string
      clear: string
    }
    sort: {
      title: string
      recent: string
      added: string
    }
    empty: string
    noFiles: string
    filesUnavailable: string
    refreshFiles: string
    /** File tree filter: only files git reports as changed under the current folder. */
    showChangedFiles: string
    /** Empty state for that filter. */
    noChangedFiles: string
    createFailed: string
    /** A file tree drop that failed on the move or copy. */
    dropFailed: string
    /** Saving a remote file tree entry into Downloads. */
    downloading: string
    downloaded: string
    downloadFailed: string
    search: {
      placeholder: string
      noResults: string
    }
    settings: string
    remote: {
      connected: string
      disconnected: string
      deviceConnectedToast: string
      lanActive: string
      lanInactive: string
      upload: {
        receiving: string
        completed: string
        failed: string
        route: string
      }
    }
    deleteSession: {
      title: string
      descriptionPrefix: string
      appDescription: string
      descriptionSuffix: string
      dontAsk: string
      delete: string
      deleting: string
    }
    removeProject: {
      title: string
      description: string
      descriptionKeepHistory: string
      deleteDataLabel: string
      remove: string
    }
    renameSession: {
      title: string
    }
    /** One-line chips under session titles (sidebar / switcher / collapsed panel). */
    pending: {
      allowTool: string
      allowApp: string
      allowComputerUse: string
      approveVideoGen: string
      confirmNamed: string
      confirmSettings: string
      confirmConfig: string
      waitingInput: string
      reviewPlan: string
      collabFallback: string
      collabOne: string
      collabOneWithRole: string
      collabTwo: string
      collabMany: string
      agentLaunch: string
      toolFallback: string
    }
    editProject: {
      title: string
      nameLabel: string
      foldersLabel: string
      addFolder: string
      addFolderRemote: string
      emptyFolders: string
      removeFolder: string
      primaryBadge: string
      restartNotice: string
    }
    projectHover: {
      sessions_one: string
      sessions_other: string
      /** Bottom terminal panel tabs, shared by the project's sessions. */
      terminalsHint: string
    }
    /** Hover card on an environment row. */
    environmentHover: {
      kindLocal: string
      kindDesktop: string
      kindNode: string
      /** The mesh member that passes this environment on. */
      sharedBy: string
      projects_one: string
      projects_other: string
      /** Free memory, as in `32GB Free`. */
      memoryFree: string
      /** Chip name or core count, then the busy share. */
      cpu: string
      /** CPU busy share when the chip name is unknown. */
      cpuPercent: string
      cpuCores_one: string
      cpuCores_other: string
    }
    /** Dialog opened from the environment card. Later settings share this dialog. */
    environmentSettings: {
      title: string
      name: string
    }
    contextMenu: {
      editProject: string
      removeProject: string
      automations: string
      miniApps: string
      hostUptimeS: string
      hostUptimeMS: string
      hostUptimeHM: string
      openMiniApp: string
      stopHost: string
      runNow: string
      edit: string
      delete: string
      noSessions: string
      showMore: string
      showLess: string
      expandChildren: string
      collapseChildren: string
      searchSessions: string
      rename: string
      renameFile: string
      newFile: string
      newFolder: string
      pin: string
      unpin: string
      hide: string
      unhide: string
      settle: string
      unsettle: string
      /** Running-action label while settle is waiting on the host. */
      settling: string
      /** Running-action label while unsettle is waiting on the host. */
      unsettling: string
      /** Shown when settle is refused because a spawn child still has an open turn. */
      settleBlocked: string
      settleAllIdleSessions: string
      markAsRead: string
      markAsUnread: string
      tags: string
      noTags: string
      tagCopiedToast: string
      /** Provider / harness session id (Claude SDK, Codex thread, …). */
      copySessionId: string
      copyWorkingDirectory: string
      openFolder: string
      /** Remote file tree: save the entry into Downloads (replaces Open Folder). */
      download: string
      openInMiniWindow: string
      /** Header menu: floats the chat over the activity panel, or docks it back. */
      floatChat: string
      dockChat: string
      dragToFloatChat: string
      releaseToFloatChat: string
      /** Header menu: turns the current window into a mini window in place. */
      convertToMiniWindow: string
      dragToMiniWindow: string
      forkToWorktree: string
      newSideChat: string
      /** @deprecated Prefer forkToSameWorktree — kept for older UI strings. */
      forkToLocal: string
      /** Same directory / no new worktree (local + remote). */
      forkToSameWorktree: string
      mentionInNewSession: string
      handbackToBot: string
      handbackToBotFailed: string
      handedBackToBotToast: string
      forkingToast: string
      forkedToast: string
      forkedLocalToast: string
      sessionIdCopiedToast: string
      sessionIdNotReadyToast: string
      workingDirCopiedToast: string
      addToChat: string
      copyPath: string
      copyRelativePath: string
      previewInBrowser: string
    }
    appDrawer: {
      miniAppsSection: string
      buildYourOwn: string
      marketplace: string
      buildAppPrompt: string
    }
  }
  shell: {
    startup: {
      title: string
      tagline: string
      openProject: string
    }
    onboarding: {
      notifications: {
        label: string
        description: string
        allowHint: string
      }
      welcome: {
        title: string
        tagline: string
        themeLabel: string
      }
      discover: {
        title: string
        subtitle: string
        scanning: string
        rescan: string
        detected: string
        notFound: string
        willDownload: string
        useManaged: string
        enableSelected: string
        skip: string
        enabling: string
        enableFailed: string
        ids: {
          claude: string
          codex: string
          opencode: string
          cursor: string
          'acp-grok': string
          'acp-antigravity': string
        }
      }
    }
    harnessAlign: {
      title: string
      subtitle: string
      checking: string
      failed: string
    }
    setup: {
      required: { title: string; description: string }
      installing: { title: string; description: string }
      success: { title: string; description: string }
      error: { title: string; description: string }
      install: string
    }
    update: {
      checking: string
      available: string
      availableHint: string
      preparing: string
      preparingShort: string
      upToDate: string
      downloading: string
      downloadingWithProgress: string
      downloadingHarnessWithProgress: string
      harnessFailed: string
      harnessError: string
      retryHarness: string
      ready: string
      restart: string
      migration: {
        pill: string
        pillDownloading: string
        pillDownloaded: string
        pillError: string
        title: string
        body: string
        keeps: string
        download: string
        downloadVersion: string
        downloading: string
        downloadedWhere: string
        downloadedSteps: string
        openAndQuit: string
        reveal: string
        later: string
        retry: string
        error: string
      }
    }
    mosaic: {
      noSpace: string
    }
    /** A terminal tab another client writes in. */
    terminal: {
      heldBy: {
        /** The computer the terminal runs on, from its own window. */
        host: string
        hostUnnamed: string
        phone: string
        desktop: string
      }
      viewOnly: string
      takeOver: string
      disconnect: string
    }
  }
  /** First launch under the new macOS bundle id, before the keychain is touched. */
  identityHandoff: { title: string; body: string; continue: string }
  notifications: {
    prime: { title: string; body: string }
    push: { body: string; test: string }
    untitledSession: string
    waitingApproval: string
    waitingInput: string
    completed: string
    stalled: string
  }
  settings: {
    bots: {
      title: string
      subtitle: string
      askMain: string
      empty: string
      list: string
      mainBadge: string
      openHome: string
      pause: string
      resume: string
      definition: string
      systemTwoTitle: string
      systemOneTitle: string
      workspaceTitle: string
      addRuntime: string
      removeRuntime: string
      defaultRuntime: string
      setDefault: string
      addDecisionModel: string
      addProject: string
      browseFolder: string
      noOpenProjects: string
      fields: {
        name: string
        emoji: string
        avatar: string
        description: string
        harness: string
        model: string
        decisionModel: string
        decisionModelOff: string
        decisionModelEmpty: string
        decisionModelUnavailable: string
        permissionMode: string
        computer: string
        projects: string
        home: string
        checkouts: string
      }
      allProjects: string
      avatarPresets: {
        visor: string
        antenna: string
        cube: string
        orb: string
        spark: string
        catbot: string
      }
      noCheckouts: string
      userDefault: string
      harnessDefault: string
      sandbox: {
        title: string
        description: string
        state: {
          'backend-missing': string
          stopped: string
          starting: string
          running: string
          error: string
        }
        backend: string
        port: string
        start: string
        stop: string
        openDisplay: string
        backendMissing: string
        signInHint: string
      }
      files: {
        soul: string
        user: string
        machine: string
        notes: string
        empty: string
        deprecated: string
        noFrontmatter: string
        noDescription: string
        saved: string
        discard: string
        placeholder: string
        userHint: string
        machineHint: string
        copyToMachine: string
        copyToMachineHint: string
        copiedToMachine: string
      }
      filesTitle: string
      filesDescription: string
      routines: {
        title: string
        description: string
        empty: string
        home: string
        isolated: string
        failures: string
        status: {
          completed: string
          error: string
          running: string
          skipped: string
          idle: string
        }
      }
      tools: {
        title: string
        description: string
        empty: string
        homeOnly: string
        unsupported: string
        disabled: string
        skill: string
        app: string
        cli: string
        reload: string
        reloading: string
        enable: string
        disable: string
        remove: string
        secrets: string
        deleteSecret: string
        confirmAction: string
        cancelAction: string
        retry: string
        missingSecrets: string
        toolsCount: string
        status: {
          connected: string
          failed: string
          needsAuth: string
          pending: string
          disabled: string
          missingSecret: string
        }
      }
      rooms: {
        title: string
        description: string
        empty: string
        create: string
        createTitle: string
        editTitle: string
        open: string
        hint: string
        tooFewBots: string
        name: string
        members: string
        turnLimit: string
        turnLimitHint: string
        deleteTitle: string
        deleteHint: string
      }
      import: {
        open: string
        title: string
        hint: string
        invalid: string
        unpaired: string
        sandboxNew: string
        soul: string
        soulCut: string
        servers: string
        serverGiven: string
        skills: string
        apps: string
        memory: string
        programs: string
        programsNotice: string
        includePrograms_one: string
        includePrograms_other: string
        memoryFiles_one: string
        memoryFiles_other: string
        rest: string
        restHint_one: string
        restHint_other: string
        restCopy_one: string
        restCopy_other: string
        restMore_one: string
        restMore_other: string
        repositories: string
        confirm: string
        done: string
      }
      export: string
      exported: string
      access: {
        title: string
        description: string
        loading: string
        loadFailed: string
        retry: string
        browserProfile: string
        browserProfileHint: string
        browserProfileAway: string
        ownProfile: string
        yourProfile: string
        userChrome: string
        userChromeHint: string
        userChromeUnavailable: string
        sessionRecords: string
        sessionRecordsHint: string
        mediaGeneration: string
        mediaGenerationHint: string
        computerApps: string
        computerAppsHint: string
        computerAppsUnavailable: string
        computerAppsEmpty: string
        devices: string
        devicesHint: string
        devicesHintAway: string
        devicesEmpty: string
        addDevice: string
        addDeviceLoading: string
        addDeviceNone: string
        addDeviceDone: string
        remove: string
      }
      behaviors: {
        tabTitle: string
        title: string
        summary: string
        summaryBehaviors: string
        summaryActions: string
        summarySkills: string
        actionsTabTitle: string
        agentFallthrough: string
        idleTerminal: string
        nodeInspector: string
        subscribedEvents: string
        modeLabel: string
        orderLabel: string
        moveEarlier: string
        moveLater: string
        openFile: string
        noCodeAvailable: string
        empty: string
        runtimeErrorTitle: string
        viewLogs: string
        rollback: string
        runBehaviorTests: string
        runActionTests: string
        testsPassed: string
        testsFailed: string
        dryRun: string
        dryRunResult: string
        noTrace: string
        enabled: string
        testFile: string
        recentRuns: string
        noEventBehaviors: string
        searchEvents: string
        noMatchingEvents: string
        filter: string
        filterByEvent: string
        filterByBehavior: string
        filterAll: string
        searchBehaviors: string
        noMatchingBehaviors: string
        noBehaviorsForFilter: string
        actionsDraftNotice: string
        actionsTitle: string
        noActions: string
        searchActions: string
        noMatchingActions: string
        selectAction: string
        actionNoDescription: string
        logsTitle: string
        clearLogs: string
        noLogs: string
        historyTitle: string
        modeDefault: string
        modeCustom: string
        deployedBadge: string
        uncommittedBadge: string
        committedBadge: string
        builtInBadge: string
        draftBadge: string
        commit: string
        committedToast: string
        commitFailed: string
        deploy: string
        deployedToast: string
        deployFailed: string
        rebase: string
        rebaseStarted: string
        rebaseUnavailable: string
        activeRelease: string
        sourceBuiltin: string
        sourceLocal: string
        sourceFork: string
        pinnedBadge: string
        forkedFrom: string
        updateBlockedTitle: string
        updateFailedTitle: string
        updateDiagnosticDetails: string
        userConstraintLabel: string
        userConstraintDisabled: string
        userConstraintEnabled: string
        userConstraintVersion: string
        baseLabel: string
        policyLabel: string
        declarationLabel: string
        effectivePipelineLabel: string
        readOnlyPreview: string
        origins: {
          initial: string
          user: string
          agent: string
          auto_update: string
          rollback: string
          restore_default: string
          migration: string
        }
        events: Record<BotBehaviorEvent['type'], string>
        eventDoc: {
          triggerLabel: string
          payloadLabel: string
          fallthroughLabel: string
          subscribedLabel: string
          subscribedValue: string
          triggers: Record<BotBehaviorEvent['type'], string>
          fallthroughs: Record<'dispatch' | 'async', string>
        }
      }
      moreActions: string
      advancedTitle: string
      advancedDescription: string
      runtimesTitle: string
      runtimesDescription: string
      runtimes: {
        loading: string
        empty: string
        defaultBadge: string
        host: string
        activeSessions: string
        modalities: string
        status: {
          ready: string
          disabled: string
          unauthenticated: string
          over_budget: string
          unavailable: string
        }
      }
      evolution: {
        loading: string
        empty: string
        recoveryTitle: string
        restoreLastWorking: string
        runNow: string
        resetShort: string
        statusHealthy: string
        statusUnhealthy: string
        revisionsCount: string
        pendingSignals: string
        evidenceCount: string
        lastReview: string
        disable: string
        restore: string
        source: string
        scope: string
        evidence: string
        revisionId: string
        sourceTask: string
        noOutcomes: string
        recentUpdates: string
        showAll: string
        showLess: string
        sources: {
          starter: string
          user: string
          import: string
          learning: string
          restore: string
        }
        statuses: {
          active: string
          superseded: string
          disabled: string
          restored: string
          failed: string
        }
      }
      changeHint: string
      editTitle: string
      editHint: string
      harnessDisabledHint: string
      deleteTitle: string
      deleteData: {
        keep_one: string
        keep_other: string
        purge_one: string
        purge_other: string
        label_one: string
        label_other: string
        elsewhere: string
        rooms_one: string
        rooms_other: string
      }
      sharedProfileTitle: string
      sharedProfileDescription: string
      machineProfileTitle: string
      machineProfileDescription: string
      notificationsTitle: string
      notificationsDescription: string
      notificationsAction: string
      perBotHint: string
      deleted: {
        title: string
        description: string
        deletedOn: string
        homeMissing: string
        restore: string
        restored: string
        purge: string
        purgeTitle: string
        purgeDescription: string
        purgeElsewhere: string
        purged: string
        loadFailed: string
      }
    }
    layout: {
      tabs: {
        general: string
        appearance: string
        browser: string
        computerUse: string
        terminal: string
        editor: string
        apps: string
        remote: string
        usage: string
        storage: string
        mediaGen: string
        providers: string
        harnesses: string
        bots: string
        devices: string
        agents: string
        skills: string
        mcp: string
        hooks: string
        plugins: string
        preferences: string
        account: string
        cloud: string
        models: string
      }
      groups: {
        app: string
        agent: string
        capabilities: string
        connections: string
      }
      target: {
        machine: string
        project: string
        noProject: string
        remoteNoProjectHint: string
        accessDenied: string
        accessDeniedHint: string
      }
      providers: {
        claude: string
        codex: string
      }
    }
    editor: {
      title: string
      lsp: {
        title: string
        projectLabel: string
        projectDescription: string
        noProject: string
        projectEnabled: string
        projectDisabled: string
        loading: string
        installed: string
        installedSystem: string
        notInstalled: string
        installing: string
        install: string
        uninstall: string
        running: string
        stop: string
        serverEnabled: string
        serverDisabled: string
        installSuccess: string
        installFailed: string
        uninstallSuccess: string
        stoppedToast: string
        searchPlaceholder: string
        filterAll: string
        filterInstalled: string
        filterEnabled: string
        noMatches: string
        manualInstall: string
        enabledProjectsLabel: string
        disableProject: string
        browseRegistry: string
        refreshRegistry: string
        showingSubset: string
        selectProject: string
        filterRecommended: string
        recommendedBadge: string
        detectedLanguages: string
        noDetectedLanguages: string
        addCustom: string
        editCustom: string
        customName: string
        customCommand: string
        customArgs: string
        customLanguages: string
        customSave: string
        customCancel: string
        customBadge: string
        serverReplaced: string
        configureTooltip: string
        indicatorLabel: string
        statusUnconfigured: string
        statusIdle: string
        statusStarting: string
        statusIndexing: string
        statusReady: string
        statusError: string
        statusNoServer: string
        statusIdleDetail: string
        statusStartingDetail: string
        statusIndexingDetail: string
        statusReadyDetail: string
        statusErrorDetail: string
        multipleServersDetail: string
        shortcutHover: string
        shortcutHoverKeysMac: string
        shortcutHoverKeysOther: string
        shortcutDefinition: string
        shortcutDefinitionKeysMac: string
        shortcutDefinitionKeysOther: string
        shortcutAutocomplete: string
        shortcutAutocompleteKeys: string
        shortcutRename: string
        shortcutRenameKeys: string
        shortcutFormat: string
        shortcutFormatKeys: string
        restartAction: string
        openSettingsAction: string
      }
    }
    dshPlugins: {
      bundledTitle: string
      bundledDescription: string
      thirdPartyTitle: string
      trustTitle: string
      trustBody: string
      npmPlaceholder: string
      installFromNpm: string
      installFromFolder: string
      installed: string
      unmetDeps: string
      empty: string
      refresh: string
      uninstall: string
      rootPath: string
      scope: {
        core: string
        standard: string
        code: string
        minimal: string
        cordis: string
      }
      status: {
        mounted: string
        unresolved: string
        failed: string
        disabled: string
      }
    }
    harnesses: {
      title: string
      subtitle: string
      hint: string
      loading: string
      enable: string
      disable: string
      enabled: string
      disabled: string
      installing: string
      progress: string
      needsAuth: string
      sourceManaged: string
      sourceExternal: string
      groupEnabled: string
      groupDisabled: string
      dragHandle: string
      selectHint: string
      experimentalBadge: string
      experimentalAcpHint: string
      configSection: string
      cliInstall: HarnessCliInstallMessages
      fields: {
        source: string
        version: string
        command: string
      }
      desc: {
        claude: string
        codex: string
        deepseek: string
        opencode: string
        cursor: string
        acpGrok: string
        acpAntigravity: string
        experimentalAcp: string
      }
      ids: {
        claude: string
        codex: string
        deepseek: string
        opencode: string
        cursor: string
        'acp-grok': string
        'acp-antigravity': string
      }
      codexAccount: {
        usageUnavailable: string
        multiDescription: string
        empty: string
        pendingAccount: string
        defaultAccount: string
        setDefault: string
        addAccount: string
        signedOut: string
        unavailable: string
        loginFailed: string
        title: string
        description: string
        email: string
        plan: string
        signIn: string
        signOut: string
        removeAccount: string
        signingIn: string
        signInOpened: string
        signInComplete: string
        signOutComplete: string
        cancel: string
        deviceCodeTitle: string
        deviceCodeDescription: string
        copyCode: string
        openPage: string
        codeCopied: string
        noProject: string
        refresh: string
      }
      cursor: {
        apiKeyTitle: string
        apiKeyDescription: string
        apiKeySaved: string
        apiKeyConfigured: string
        apiKeyConfiguredAnonymous: string
        apiKeyMissing: string
        apiKeyReplacePlaceholder: string
        saveKey: string
        replaceKey: string
        cloudTitle: string
        cloudDescription: string
        cloudEnabled: string
        localEnabled: string
        autoCreatePr: string
        workOnCurrentBranch: string
        saveRuntime: string
        modelsTitle: string
        modelsDescription: string
        modelsEmpty: string
        modelsEnableAll: string
        modelsDisableAll: string
        settingSourcesTitle: string
        settingSourcesDescription: string
        settingSourceProject: string
        settingSourceUser: string
        settingSourcePlugins: string
        mcpAppsCompatTitle: string
        mcpAppsCompatDescription: string
        envVarsTitle: string
        envVarsDescription: string
        envVarsPlaceholder: string
        forceRecoverTitle: string
        forceRecoverDescription: string
        forceRecoverAction: string
        forceRecoverNeedSession: string
        forceRecoverLocalOnly: string
        forceRecoverDone: string
        cloudAgentsTitle: string
        cloudAgentsEmpty: string
        cloudAgentsRefresh: string
        cloudAgentsArchive: string
        cloudAgentsDelete: string
        browserLogin: string
        browserLoginDescription: string
        browserLoginDone: string
        browserLogout: string
        toolPresetTitle: string
        toolPresetDescription: string
        toolPresetDefault: string
        toolPresetReadonly: string
        toolPresetNoShell: string
        usageTitle: string
        usageRefresh: string
        usageEmpty: string
        usageTokens: string
        usageCost: string
      }
      states: {
        disabled: string
        missing: string
        installing: string
        needs_auth: string
        ready: string
        incompatible: string
        error: string
      }
    }
    remote: {
      pageTitle: string
      tabs: {
        thisComputer: string
        thisMac: string
        otherDevices: string
      }
      deviceKind: { mac: string; pc: string; linux: string; phone: string; server: string }
      thisDevice: {
        mobile: { title: string; description: string; empty: string }
        mobileApp: {
          title: string
          titleAlpha: string
          ios: string
          android: string
          version: string
          unavailable: string
          unreachable: string
          copyLink: string
          testflightLinkCopied: string
          apkLinkCopied: string
          retry: string
        }
        desktop: {
          title: string
          empty: string
          pairedAt: string
          hostError: string
          removed: string
          accessOff: string
          allow: string
          allowUpdate: string
          allowUpdateHint: string
          grantedTitle: string
          grantedBody: string
          pairing: {
            scan: string
            grants: string
            prompt: string
            granted: string
            expired: string
            cancelled: string
            failed: string
          }
        }
      }
      otherDevices: {
        title: string
        subtitle: string
      }
      addDesktop: {
        button: string
        title: string
        description: string
        waiting: string
        codeTitle: string
        codeHint: string
        pairing: string
        paired: string
        retry: string
        errors: {
          qrExpired: string
          cancelled: string
          invalid: string
          unsupportedVersion: string
          expired: string
          used: string
          rejected: string
          unreachable: string
          channelRequired: string
          channelAuth: string
        }
      }
      channels: {
        addDevice: string
        empty: string
        desktop: { title: string; description: string }
        ssh: { title: string; description: string }
        tailscale: { title: string; description: string }
        localLab: {
          title: string
          description: string
          connect: string
          reconnect: string
          offline: string
          online: string
          startHint: string
          connectSuccess: string
          connectSuccessExisting: string
          refreshStatus: string
        }
      }
      mesh: {
        title: string
        subtitle: string
        treeTitle: string
        treeHint: string
        graph: {
          zoomIn: string
          zoomOut: string
          resetView: string
          switchToTopology: string
          switchToRadial: string
          filterAll: string
          filterControlled: string
          filterControllers: string
          closeInspector: string
          legendOnline: string
          legendLegacy: string
          legendOffline: string
          legendRoles: string
          mobileAppButton: string
          clickToInspect: string
        }
        thisDevice: string
        centerBadge: string
        ownerBadge: string
        adminBadge: string
        memberBadge: string
        legacyBadge: string
        passedOnBadge: string
        viaDevice: string
        grantCount: string
        noGrants: string
        fullControlCount: string
        suspendedStatus: string
        needsUpgradeStatus: string
        emptyTree: string
        selector: {
          label: string
          none: string
          unnamed: string
          defaultName: string
          devices_one: string
          devices_other: string
          left: string
          returnTo: string
          forget: string
          create: string
          join: string
        }
        roles: {
          title: string
          controller: string
          controllerDescription: string
          worker: string
          workerDescription: string
          last: string
          phoneOnly: string
          onlyController: string
          giveUp: string
          giveUpQuestion: string
          changeOnController: string
          changeOn: string
        }
        allowControlHint: { paired: string; all: string }
        personal: {
          resources: string
          connection: string
          agent: string
          tools: { browser: string; computer: string; device: string; 'ai.provider': string }
          cpu: string
          os: string
          memory: string
          unifiedMemory: string
          gpu: string
          vram: string
          memoryUsed: string
          gpuMemory: string
          whenOnline: string
          closed: string
          notController: string
          noResources: string
          remove: string
          removeQuestion: string
          leaveQuestion: string
        }
        create: {
          title: string
          description: string
          name: string
          submit: string
        }
        addMenu: {
          button: string
          addPhone: string
          addSshHost: string
          addDesktop: string
          joinMesh: string
          adminOnly: string
        }
        addSsh: {
          title: string
          description: string
          joining: string
        }
        leave: {
          modeLabel: string
          returnsTo: string
          alone: string
          unreachable: string
          withBrought_one: string
          withBrought_other: string
          notMoved: string
        }
        profiles: {
          ownedBy: string
          forget: string
          forgetTitle: string
          forgetDescription: string
        }
        status: {
          notInMesh: string
          notInMeshHint: string
          createMesh: string
          joinMesh: string
          leaveMesh: string
          leaveConfirmTitle: string
          leaveConfirmDescription: string
          frozenWarning: string
          meshIdLabel: string
          refreshDevices: string
          refreshing: string
          reconnect: string
          checked: string
          empty: string
          connected: string
          noGrants: string
          noRoute: string
          refused: string
          failed: string
          managed: string
          deviceCount: string
        }
        inspector: {
          selfTitle: string
          memberTitle: string
          legacyTitle: string
          categoryDesktop: string
          categorySelf: string
          categoryNode: string
          categoryPhone: string
          meshHubTitle: string
          meshHubDescription: string
          linkDesktopMesh: string
          shareFilterTitle: string
          shareFilterAll: string
          shareFilterClientHint: string
          shareFilterNoClients: string
          incomingSummaryTitle: string
          incomingSummaryDescription: string
          incomingSummaryEmpty: string
          controlledRoleTitle: string
          controllerRoleTitle: string
          tabControlled: string
          tabSharing: string
          nodeConnectionTitle: string
          passedOnOnlyHint: string
          phoneAccessTitle: string
          dangerZone: string
          offeredTitle: string
          offeredDescription: string
          governanceTitle: string
          activityTitle: string
          activityEmpty: string
          activityDirect: string
          activityReported: string
          suspendLabel: string
          resumeLabel: string
          offersToMe: string
          offersToMeEmpty: string
          remoteGrantsTitle: string
          remoteGrantsDescription: string
          remoteGrantsLoading: string
          remoteGrantsError: string
          remoteGrantsRetry: string
          moreActions: string
          copyFingerprint: string
          fingerprintCopied: string
          handoverButton: string
          makeAdmin: string
          removeAdmin: string
          handoverTitle: string
          joinMesh: string
          handoverDescription: string
          handoverConfirm: string
          removeButton: string
          removeConfirmTitle: string
          removeConfirmDescription: string
        }
        grants: {
          title: string
          description: string
          copyFrom: string
          fullTrustBadge: string
          fullTrustHint: string
          fromAdminRole: string
          offOnDevice: string
          blockedOnDevice: string
          block: string
          unblock: string
          blockHint: string
          fullControl: string
          fullControlDescription: string
          advancedTitle: string
          capabilityDescriptions: {
            agent: string
            browser: string
            computer: string
            device: string
            'ai.provider': string
            access: string
          }
          passedOnTitle: string
          passedOnOrigin: string
          passedOnPath: string
          forwardedTitle: string
          forwardedDescription: string
          heldThrough: string
          heldUnreachable: string
          notHeld: string
          stepNotCovered: string
          notHeldError: string
          originNode: string
          originDesktop: string
          writtenBy: string
          scopeAll: string
          scopeHarnesses: string
          scopeDeviceKinds: string
          capabilityNames: {
            agent: string
            browser: string
            computer: string
            device: string
            'ai.provider': string
            access: string
          }
        }
        admit: {
          phoneTitle: string
          phoneDescription: string
          phoneHint: string
          desktopTitle: string
          desktopDescription: string
          linkLabel: string
          copyLink: string
          codeApart: string
          adminPhoneHint: string
          waiting: string
          codeLabel: string
          copied: string
          admittedSuccess: string
          expired: string
          rejected: string
          failed: string
          retry: string
        }
        join: {
          title: string
          description: string
          inviteLabel: string
          invitePlaceholder: string
          codeLabel: string
          codePlaceholder: string
          replaceWarning: string
          roleLabel: string
          carryLabel: string
          carryHint: string
          notMoved: string
          submit: string
          joining: string
          joinedSuccess: string
        }
      }
    }
    environments: {
      title: string
      subtitle: string
      connect: string
      disconnect: string
      forget: string
      forgetConfirm: string
      rename: string
      create: string
      /** Section for the environment running on this computer. */
      thisComputer: string
      retryNow: string
      repairPairing: string
      addSuccess: string
      credentialInMemoryOnly: string
      /** How a connected node is reached right now. */
      path: { label: string; lan: string; tailscale: string; relay: string; ssh: string; direct: string }
      noSessionsCapability: string
      nodeOutdated: string
      nodeOutdatedManual: string
      olderProtocolVersion: string
      upgradeNode: string
      upgradingNode: string
      desktopOutdated: string
      desktopOutdatedManual: string
      updateDesktop: string
      redeployDevNode: string
      upgradeNodeSuccess: string
      redeployDevNodeSuccess: string
      accessOff: string
      accessPaused: string
      offline: string
      state: {
        available: string
        connecting: string
        synchronizing: string
        connected: string
        disconnected: string
        backoff: string
        blocked: string
      }
      blockReason: {
        auth: string
        protocol_incompatible: string
        revoked: string
        invalid_config: string
        identity_conflict: string
        user: string
      }
      add: {
        trigger: string
        title: string
        description: string
        titleSsh: string
        descriptionSsh: string
        sshTab: string
        manualTab: string
        knownHostsTab: string
        addNewHostTab: string
        sshHostsLabel: string
        sshHostsHint: string
        sshHostsEmpty: string
        sshPickRequired: string
        sshManualOption: string
        manualSshSection: string
        destination: string
        destinationHint: string
        autoInstallHint: string
        uploadInstallHint: string
        advanced: string
        autoDetected: string
        remoteExec: string
        remoteExecHint: string
        remotePort: string
        sshPort: string
        identityFile: string
        identityFileHint: string
        label: string
        progress: {
          probing: string
          build: string
          npm: string
          upload: string
          starting: string
          pairing: string
        }
        submit: string
      }
    }
    appearance: {
      title: string
      interface: string
      palette: {
        customize: string
        hue: string
        advanced: string
        reset: string
        resetAll: string
        lightPalette: string
        darkPalette: string
        overriddenHues: string
        customized: string
        noCustomizations: string
      }
      theme: {
        label: string
        system: string
        light: string
        dark: string
      }
    }
    browser: {
      title: string
      preferences: {
        title: string
      }
      profiles: {
        title: string
        enable: string
        description: string
        create: string
        createTitle: string
        nameLabel: string
        namePlaceholder: string
        shareOnCreate: string
        badgeUser: string
        badgeAgent: string
        sharedDesc: string
        setUserDefault: string
        setAgentDefault: string
        clearData: string
        cleared: string
        renamed: string
        deleted: string
        deleteTitle: string
        deleteConfirm: string
        footnote: string
      }
      ownBrowser: {
        title: string
        installTitle: string
        installAnother: string
        connectedStatus: string
        disabledStatus: string
        controlToggle: string
        allConnected: string
        unknownBrowser: string
        disconnected: { label: string; description: string }
        connected: { label: string; description: string }
        drag: string
        show: string
        steps: {
          choose: string
          open: string
          drag: string
          openPage: string
          copyAddress: string
          copied: string
          openFailed: string
        }
      }
      downloadDir: {
        label: string
        description: string
        usingSystemDefault: string
        change: string
        reset: string
      }
      userAgent: {
        label: string
        description: string
        inheritGlobal: string
        customPlaceholder: string
        saveCustom: string
        presets: {
          superone: string
          chrome: string
          safari: string
          mobile: string
          custom: string
        }
      }
      cdp: {
        label: string
        description: string
      }
      webmcp: {
        title: string
        description: string
        restartNote: string
        grants: {
          title: string
          empty: string
          remove: string
          toolCount: string
        }
      }
      experimental: {
        title: string
        description: string
        requiresCdp: string
        cookies: { label: string; description: string }
        emulate: { label: string; description: string }
        mock: { label: string; description: string }
      }
    }
    terminal: {
      title: string
      rules: {
        title: string
        description: string
        empty: string
        remove: string
        error: string
        retry: string
        remoteBadge: string
      }
    }
    computerUse: {
      title: string
      enable: {
        label: string
        description: string
      }
      pictureInPicture: {
        label: string
        description: string
      }
      dedicatedDisplay: {
        label: string
        description: string
        singleDisplayDescription: string
        current: string
        unavailable: string
      }
      allowAll: {
        label: string
        description: string
      }
      alwaysAllow: {
        title: string
        description: string
        add: string
        empty: string
        remove: string
        searchPlaceholder: string
        loadingApps: string
        emptyRunning: string
      }
      permissions: {
        title: string
        description: string
        button: string
        buttonGranted: string
        requestAccessibility: string
        requestScreenRecording: string
        opening: string
        checking: string
        requested: string
        alreadyGranted: string
        accessibility: string
        screenRecording: string
        accessibilityGrantedShort: string
        accessibilityMissing: string
        screenRecordingGrantedShort: string
        screenRecordingMissing: string
        helperName: string
        dragHint: string
        stepAccessibility: string
        stepScreenRecording: string
        dragHintAccessibility: string
        dragHintScreenRecording: string
        accessibilityGranted: string
        accessibilityGrantedHint: string
        continueToScreenRecording: string
        screenRecordingGranted: string
        allGrantedHint: string
        done: string
        recheck: string
        rechecking: string
        recheckStillMissing: string
      }
    }
    general: {
      title: string
      privacy: string
      appearance: string
      updates: string
      power: string
      window: string
      closeAction: {
        label: string
        ask: string
        askDescription: string
        minimizeToTray: string
        minimizeToTrayDescription: string
        updated: string
        failed: string
      }
      tray: {
        open: string
        quit: string
        closePromptTitle: string
        closePromptDetail: string
        minimizeToTray: string
        quitApp: string
        quitConfirmTitle: string
        quitConfirmDetailIdle: string
        quitConfirmDetailRunning: string
        quitConfirmButton: string
      }
      languageRegion: string
      terminal: string
      terminalTheme: {
        light: string
        dark: string
      }
      terminalFontSize: {
        label: string
        description: string
      }
      terminalFont: {
        label: string
        description: string
      }
      mermaid: string
      mermaidTheme: {
        light: string
        dark: string
      }
      uiFont: {
        label: string
        description: string
      }
      font: {
        systemDefault: string
      }
      analytics: {
        label: string
        description: string
        enabled: string
        disabled: string
      }
      powerMode: {
        label: string
        system: string
        systemDescription: string
        preventIdleSleep: string
        preventIdleSleepDescription: string
        lidClosedOnAc: string
        lidClosedOnAcDescription: string
        updated: string
        confirmTitle: string
        confirmDescription: string
        warning: string
        macPermission: string
        linuxNote: string
        confirm: string
        failed: string
      }
      media: string
      notifications: {
        section: string
        enabled: { label: string; description: string }
        channels: {
          label: string
          desktop: string
          phone: string
          webhook: string
          sms: string
          call: string
          hint: string
          desktopStatus: string
          phoneStatus: string
          phoneEmpty: string
          notSetUp: string
          needsTwilio: string
          twilioStatus: string
          setUp: string
          edit: string
          remove: string
          test: string
          testOn: string
          testSent: string
          saved: string
          keepSecret: string
          webhookFormat: string
          webhookUrl: string
          accountSid: string
          authToken: string
          fromNumber: string
          toNumber: string
          formats: { slack: string; discord: string; feishu: string; json: string }
        }
        kinds: {
          label: string
          summaryAll: string
          summarySome: string
          permission: string
          question: string
          plan: string
          confirm: string
          completed: string
          stalled: string
          agent: string
        }
      }
      storage: {
        section: string
        label: string
        description: string
        summary: string
        pending: string
        uploadLabel: string
        stuck: string
        stuckRetry: string
        needsRedelivery: string
        retrying: string
        cleanupLabel: string
        cleanupDescription: string
        reclaimable: string
        nothingReclaimable: string
        reclaim: string
        reclaiming: string
        reveal: string
        freed: string
        freedNothing: string
        unreadable: string
      }
      imageProvider: {
        label: string
        description: string
        auto: string
      }
      videoProvider: {
        label: string
        description: string
        auto: string
      }
      speechProvider: {
        label: string
        description: string
        auto: string
      }
      speechVoice: {
        label: string
        description: string
        loading: string
        unavailable: string
        loadFailed: string
        fallback: string
        saveFailed: string
        retry: string
        voiceId: string
        voiceIdPlaceholder: string
        useVoiceId: string
        preview: string
        previewStop: string
        previewFailed: string
        previewUnavailable: string
        previewInvalid: string
        previewNotFound: string
        previewMissing: string
      }
      transcriptionProvider: {
        label: string
        description: string
        auto: string
      }
      harness: string
      defaultHarness: {
        label: string
        description: string
        auto: string
        updated: string
      }
      secondaryHarness: {
        label: string
        description: string
        auto: string
        updated: string
        duplicate: string
      }
      harnessOptions: {
        claude: string
        codex: string
        opencode: string
        deepseek: string
      }
      experimental: string
      voice: string
      doubaoVoice: {
        frontend: { label: string; description: string }
        frontendDoubao: string
        frontendGemini: string
        speaker: { label: string; description: string }
        geminiSpeaker: { label: string; description: string }
        speakers: {
          vv: string
          xiaohe: string
          yunzhou: string
          xiaotian: string
          tim: string
          dacey: string
          stokie: string
        }
        geminiVoices: {
          Zephyr: string
          Puck: string
          Charon: string
          Kore: string
          Fenrir: string
          Leda: string
          Orus: string
          Aoede: string
          Callirrhoe: string
          Autonoe: string
          Enceladus: string
          Iapetus: string
          Umbriel: string
          Algieba: string
          Despina: string
          Erinome: string
          Algenib: string
          Rasalgethi: string
          Laomedeia: string
          Achernar: string
          Alnilam: string
          Schedar: string
          Gacrux: string
          Pulcherrima: string
          Achird: string
          Zubenelgenubi: string
          Vindemiatrix: string
          Sadachbia: string
          Sadaltager: string
          Sulafat: string
        }
        apiKey: {
          label: string
          description: string
          placeholder: string
          save: string
          cancel: string
          change: string
          clear: string
        }
        geminiApiKey: {
          label: string
          description: string
          placeholder: string
        }
      }
      experimentalAgents: {
        label: string
        description: string
        enabled: string
        disabled: string
      }
      defaultLaunchPreapproval: {
        label: string
        description: string
        enabled: string
        disabled: string
      }
      experimentalBots: {
        label: string
        description: string
        enabled: string
        disabled: string
      }
      experimentalClaudeOpenAiChat: {
        label: string
        description: string
        enabled: string
        disabled: string
      }
      experimentalRemoteNodes: {
        label: string
        description: string
        enabled: string
        disabled: string
      }
      experimentalMesh: {
        label: string
        description: string
        enabled: string
        disabled: string
      }
      experimentalJev: {
        label: string
        description: string
        provider: { label: string; description: string; auto: string }
      }
      autoExpandFileDiffs: {
        label: string
        description: string
      }
      editor: string
      editorVimMode: {
        label: string
        description: string
        enabled: string
        disabled: string
      }
      editorRelativeLineNumbers: {
        label: string
        description: string
        enabled: string
        disabled: string
      }
      autoExpandReasoning: {
        label: string
        description: string
      }
      detailChatMode: {
        label: string
        description: string
      }
      sessionContinuationHint: {
        label: string
        description: string
      }
      sessionContinuationThreshold: {
        label: string
        description: string
      }
      crispText: {
        label: string
        description: string
      }
      liquidGlass: {
        label: string
        description: string
      }
      language: {
        label: string
        description: string
        system: string
        english: string
        chinese: string
        updated: string
      }
      appIcon: {
        label: string
        description: string
        choose: string
        reset: string
        updated: string
        resetDone: string
      }
      checkUpdates: {
        label: string
        description: string
        action: string
        failed: string
      }
      alphaBuild: {
        label: string
        description: string
        action: string
      }
    }
    preferences: {
      title: string
      claudeSubtitle: string
      codexSubtitle: string
      /** Shown when a node's settings cannot be read. */
      nodeLoadFailed: string
      import: {
        section: string
        label: string
        description: string
        detect: string
        detecting: string
        none: string
        dialogTitle: string
        dialogDescription: string
        confirm: string
        importing: string
        done: string
        error: string
      }
      sections: { project: string; user: string }
      /** DeepSeek: which models the agent may pick when it starts a subagent. */
      dshSubagentModels: {
        section: string
        label: string
        description: string
        modelsLabel: string
        modelsDescription: string
        loading: string
        empty: string
        noneSelected: string
      }
      /** Empty state when Codex preferences has no project-scoped fields. */
      projectEmptyCodex: string
      defaultProvider: { label: string; description: string; claudeDescription: string; codexDescription: string }
      outputStyle: {
        label: string
        description: string
        defaultName: string
        updated: string
      }
      permissionMode: {
        label: string
        description: string
        updated: string
      }
      fastMode: {
        label: string
        description: string
        updated: string
      }
      realtimeVoice: {
        label: string
        description: string
        menuTitle: string
        loading: string
        loadFailed: string
        updated: string
        preview: string
        stopPreview: string
        retry: string
        previewUnavailable: string
        previewFailed: string
        groups: {
          americanEnglish: string
          britishEnglish: string
          brazilianPortuguese: string
          french: string
          german: string
          hindi: string
          japanese: string
          korean: string
          mexicanSpanish: string
          other: string
        }
      }
      sandbox: {
        label: string
        description: string
        menuTitle: string
        updated: string
        statusUnsupported: string
        statusReady: string
        statusMissing: string
        statusNotProbed: string
        installHintTitle: string
        probeNow: string
        reProbe: string
      }
      defaultModel: {
        label: string
        description: string
        claudeDescription: string
        codexDescription: string
        loading: string
        empty: string
        emptyNoProject: string
        updated: string
        systemDefault: string
        claudeUpdated: string
        claudeSystemDefault: string
        codexUpdated: string
        codexSystemDefault: string
      }
      effort: {
        label: string
        description: string
        chooseModel: string
        unsupported: string
        updated: string
        systemDefault: string
        levels: {
          low: string
          medium: string
          high: string
          xhigh: string
          max: string
        }
      }
      reasoningEffort: {
        label: string
        description: string
        updated: string
        systemDefault: string
      }
      askPreviewFormat: {
        label: string
        description: string
        updated: string
        options: { markdown: string; html: string }
      }
      askWhenAutoModeCannotCheck: {
        label: string
        description: string
        on: string
        off: string
      }
      drawModInterfaces: {
        label: string
        description: string
        on: string
        off: string
      }
      modDevFolders: {
        label: string
        description: string
        add: string
        remove: string
        updated: string
      }
    }
    usage: {
      title: string
      backfilling: string
      loadFailed: string
      presets: {
        today: string
        '7d': string
        '30d': string
        '90d': string
        all: string
      }
      harness: {
        all: string
        claude: string
        codex: string
        grok: string
        antigravity: string
        cursor: string
        opencode: string
      }
      summary: {
        totalTokens: string
        estimatedCost: string
        estimatedCostHint: string
        unpricedHint: string
        sessions: string
        messages: string
      }
      daily: {
        titleByHarness: string
        titleByTokenType: string
        titleToday: string
        titleHeatmap: string
        empty: string
      }
      heatmap: {
        less: string
        more: string
        tokens: string
        noActivity: string
      }
      tokenTypes: {
        input: string
        output: string
        cacheRead: string
        cacheCreation: string
      }
      tooltip: {
        total: string
        avg: string
      }
      byModel: {
        title: string
        empty: string
        harness: string
        model: string
        total: string
        cost: string
        unpriced: string
        input: string
        output: string
        cacheRead: string
        cacheCreation: string
      }
    }
  }
  chat: {
    stopGeneration: string
    stoppingGeneration: string
    interruptFailed: string
    decisionFailed: string
    sessionContinuation: {
      title: string
      lead: string
      mentionsThis: string
      collaborationKept: string
      approve: string
      dismiss: string
      continuedIn: string
      handedOffTo: string
      openSuccessor: string
      handoffBadge: string
      handoffDivider: string
      handoffDividerUnknown: string
      handoffLoading: string
      handoffLoadError: string
      handoffEmpty: string
      handoffRetry: string
      mentionUpToTurn: string
      mentionUpToHere: string
      mentionUpToTitle: string
      mentionUpToHereTitle: string
    }
    remoteController: {
      badge: string
      badgeUnknown: string
      controlling: string
      controllingUnknown: string
      controllingPhoneUnknown: string
      disconnect: string
      disconnectFailed: string
      reconnect: string
      reconnectFailed: string
      takeOver: string
      takeOverFailed: string
    }
    runtimeHandoff: {
      waiting: string
      stop: string
      forceQuit: string
      forceQuitHint: string
      forceQuitFailed: string
    }
    botControl: {
      controlling: string
      takeOver: string
      takeOverFailed: string
    }
    mods: {
      paneClosed: string
      closePane: string
      clientFault: string
      spinnerWord: string
      copiedToClipboard: string
      drawnBy: string
      resultRewritten: string
      resultRewrittenHint: string
    }
    realtimeVoice: {
      scrollToBottom: string
      start: string
      stop: string
      muteMicrophone: string
      unmuteMicrophone: string
      muteOutput: string
      unmuteOutput: string
      pause: string
      resume: string
      paused: string
      interrupted: string
      taskRunning: string
      listening: string
      timeline: string
      waiting: string
      connecting: string
      starting: string
      microphoneMuted: string
      returnToVoice: string
      showConversation: string
      /** `Show {{agent}} thread` — the session's coding agent. */
      showThread: string
      showTimeline: string
      stopping: string
      emptyTimeline: string
      timelineLoadFailed: string
      offerFailed: string
      connectionTimedOut: string
      speaking: string
      silence: string
      callStartedAt: string
      delegation: {
        label: string
        transcript: string
        /** `Open in {{agent}} thread` */
        openThread: string
        viewPlan: string
      }
    }
    compactMode: {
      detail: string
      workingFor: string
      toolCalls: string
      filesChanged: string
    }
    placeholder: {
      addInstructions: string
      codexPlan: string
      codexReject: string
      codexAsk: string
      claudePlan: string
      claudeAsk: string
      openCodePlan: string
      openCodeAsk: string
      cursorPlan: string
      cursorAsk: string
      deepseekPlan: string
      deepseekAsk: string
      acpPlan: string
      acpAsk: string
      botPlan: string
      botAsk: string
    }
    acpCommands: {
      clearDesc: string
      recapDesc: string
      mcpDesc: string
      workflowsDesc: string
      loading: string
      updating: string
      loadingHint: string
    }
    goal: {
      label: string
      /** Chip label once the harness reports the goal complete. */
      achieved: string
      /** `{{harness}} Goal` — the harness owns the goal, so it owns the title. */
      title: string
      /** Slash-command palette row; short, unlike the dialog description. */
      commandDesc: string
      noSession: string
      /** Tooltip on the goal-mode chip's close button. */
      exitCompose: string
      /** Tooltip on the achieved chip's close button. */
      dismiss: string
      edit: string
      pause: string
      resume: string
      clear: string
      lastReason: string
      /** Copy for harnesses whose goal is something to pursue (Codex, Grok). */
      objective: {
        argumentHint: string
        /** Composer placeholder while goal mode is on. */
        composePlaceholder: string
      }
      /** Copy for harnesses whose goal is a condition to satisfy (Claude). */
      condition: {
        argumentHint: string
        composePlaceholder: string
      }
      statuses: {
        active: string
        paused: string
        blocked: string
        usageLimited: string
        budgetLimited: string
        complete: string
      }
    }
    dropToAttach: string
    promptSuggestion: {
      clickToAccept: string
    }
    nativeInbox: {
      disconnected: string
      controlsUnavailable: string
      title: string
      steer: string
      queue: string
      toSteer: string
      toQueue: string
      cancel: string
      attachments: string
      attachedInput: string
      recovering: string
      failed: string
    }
    queuedActions: {
      start: string
      steer: string
      steering: string
      edit: string
      delete: string
    }
    contextUsage: {
      usedOfMax: string
      percent: string
      tokens: string
      exceeds: string
      cost: string
      free: string
    }
    /** Composer send failures (local IPC or remote node). */
    send: {
      failed: string
      remoteUnavailable: string
    }
    /** Actions on a user message the host never took. */
    sendFailure: {
      resend: string
      edit: string
    }
    interrupted: string
    cursor: {
      apiKeyPrompt: {
        title: string
        description: string
        placeholder: string
        getKey: string
        save: string
      }
    }
    permissionModeTitle: string
    sessionModeTitle: string
    sandboxModeTitle: string
    deepseekPermissionPresets: {
      readOnly: { label: string; description: string }
      workspaceWrite: { label: string; description: string }
      fullAccess: { label: string; description: string }
    }
    permissionModes: {
      default: { label: string; description: string }
      acceptEdits: { label: string; description: string }
      auto: { label: string; description: string }
      plan: { label: string; description: string }
      dontAsk: { label: string; description: string }
      bypassPermissions: { label: string; description: string }
    }
    /** Grok Build / ACP permission baseline — product language differs from Claude. */
    acpPermissionModes: {
      title: string
      subtitle: string
      ask: { label: string; description: string }
      plan: { label: string; description: string }
      acceptEdits: { label: string; description: string }
      auto: { label: string; description: string }
      antigravityAuto: { label: string; description: string }
      antigravityBypass: { label: string; description: string }
      alwaysApprove: { label: string; description: string }
      autoFailClosedToast: string
      contextWindowLabel: string
      contextWindowPreserve: string
    }
    /** Cursor SDK modes — Agent / Plan / Full Access (sandbox is separate). */
    cursorPermissionModes: {
      agent: { label: string; description: string }
      plan: { label: string; description: string }
      fullAccess: { label: string; description: string }
    }
    sandboxModes: {
      off: { label: string; description: string }
      on: { label: string; description: string }
      auto: { label: string; description: string }
    }
    sandboxUnsupportedTooltip: string
    sandboxConditionalNotReady: string
    suggestions: {
      openProject: string
      addProject: string
      poweredBy: string
      selectProject: string
      noProjects: string
      others: string
      acpLabel: string
      selectAgent: string
      agentNotInstalled: string
      agentInstallHint: string
      noHarnessEnabled: string
      enableHarnesses: string
    }
    additionalDirs: {
      label: string
      scopes: {
        workspace: string
        user: string
        project: string
        session: string
      }
    }
    dirManager: {
      project: string
      projectHint: string
      session: string
      sessionHint: string
      empty: string
      unsupported: string
    }
    plan: {
      review: string
      requestedPermissions: string
      approve: string
      approveAccept: string
      approveAuto: string
      reject: string
      feedbackPlaceholder: string
      /** Freeform when both approve and reject can carry feedback (Grok/ACP). */
      feedbackPlaceholderBoth: string
      commentHint: string
      emptyPlan: string
      comments: string
      commentOn: string
      addComment: string
      commentPlaceholder: string
      saveComment: string
      cancelComment: string
      removeComment: string
      editComment: string
      switchTo: string
      acceptEdits: string
      auto: string
      afterApproval: string
      label: string
      approved: string
      rejected: string
      planApproved: string
      planRejected: string
    }
    rewind: {
      title: string
      confirmDescription: string
      cannotRestore: string
      previewFailed: string
      codeAlreadyRestored: string
      changes: string
      andOtherFiles_one: string
      andOtherFiles_other: string
      noEffectNote: string
      restoring: string
      options: {
        codeAndChat: string
        conversation: string
        code: string
        cancel: string
      }
      toast: {
        codeAndChat: string
        conversation: string
        code: string
      }
    }
    scrollIndicator: {
      compactTitle: string
      compactExpandedDesc: string
      compactCollapsedDesc: string
      expandTooltip: string
      collapseTooltip: string
    }
    /** Grok last-turn summary / session recap chrome labels. */
    turnMeta: {
      summaryLabel: string
      recapLabel: string
      generatingRecap: string
    }
    modelChange: string
    /** Automatic model swap row (SDK `model_fallback`). */
    modelFallback: {
      title: string
      switchedTo: string
      switched: string
      localOnly: string
      localBadge: string
      localBadgeGeneric: string
      localBody: string
      declined: string
      declinedNoModel: string
      noFallback: string
      declinedBody: string
      declinedBodyWithReason: string
      reason: {
        overloaded: string
        server_error: string
        model_not_found: string
        permission_denied: string
        model_blocked: string
        last_resort: string
        refusal: string
      }
    }
    pasteChip: {
      title_one: string
      title_other: string
      unsaved: string
      view: string
      viewEdit: string
      copy: string
    }
    attachmentChip: {
      open: string
      edit: string
    }
    attachmentOriginal: {
      stageFailed: string
      uploading: string
      failed: string
      retry: string
      failedReattach: string
      waiting: string
    }
    remoteFile: {
      stageFailed: string
      folderUnsupported: string
      confirmLarge: string
      uploading: string
      failed: string
      failedReattach: string
    }
    userSelectionChip: {
      title_one: string
      title_other: string
      popoverTitle_one: string
      popoverTitle_other: string
    }
    selectionMenu: {
      copy: string
      addToChat: string
      askInSideChat: string
      addComment: string
    }
    replyComments: {
      count_one: string
      count_other: string
    }
    messageMenu: {
      copy: string
      copied: string
      copyFailed: string
      speak: string
      stopSpeaking: string
      pauseSpeaking: string
      resumeSpeaking: string
      playSaved: string
      speakFailed: string
      speakTruncated: string
    }
    transcriptWindow: {
      earlierPart: string
      omitted: string
      loadingTool: string
      foldLoading_one: string
      foldLoading_other: string
      foldLoadingSteps: string
      foldFailed: string
      foldRetry: string
      loadEarlier: string
      loadNewer: string
      paging: string
      resyncing: string
    }
    systemNotice: {
      details: string
      transcript: string
      config: string
      data: string
      diskFull: string
      quotaFull: string
      writeFailed: string
      storageFailure: string
      resumeWarning: string
      storageBadge: string
      warningBadge: string
      suggestionBadge: string
      noticeBadge: string
    }
    pluginNotice: {
      errorBadge: string
    }
    error: {
      detailsToggle: string
      copy: string
      copied: string
      title: {
        auth: string
        verificationRequired: string
        orgNotAllowed: string
        billing: string
        rateLimit: string
        overloaded: string
        modelNotFound: string
        serverError: string
        promptTooLong: string
        imageError: string
        maxOutputTokens: string
        maxTurns: string
        budgetExhausted: string
        sandboxUnavailable: string
        initializationError: string
        configInvalid: string
        runtimeUpdateRequired: string
        malformedToolUse: string
        invalidRequest: string
        unknown: string
      }
      hint: {
        auth: string
        verificationRequired: string
        orgNotAllowed: string
        billing: string
        rateLimit: string
        overloaded: string
        modelNotFound: string
        serverError: string
        promptTooLong: string
        imageError: string
        maxOutputTokens: string
        maxTurns: string
        budgetExhausted: string
        sandboxUnavailable: string
        initializationError: string
        configInvalid: string
        runtimeUpdateRequired: string
        malformedToolUse: string
        invalidRequest: string
        unknown: string
      }
    }
    scheduledSend: {
      continueOnReset: string
      sendAt: string
      toggle: string
      date: string
      time: string
      accept: string
      cancel: string
      dismiss: string
      sendNow: string
      queued: string
      hintIdle: string
      hintNeedsDraft: string
      hintRateLimit: string
      explainOffer: string
    }
    runningCommand: string
    sending: string
    submitting: string
    creatingSession: string
    opencode: {
      modelsRefreshed: string
      modelsRefreshFailed: string
      agent: string
      defaultAgent: string
      noAgents: string
      refreshAgents: string
      loadingAgents: string
      agentsRefreshed: string
      agentsRefreshFailed: string
      nativePermissions: string
    }
    turnMarker: {
      error: string
      reviewStarted: string
      reviewComplete: string
      compacted: string
    }
    codex: {
      modelsRefreshed: string
      modelsRefreshFailed: string
      statusRunning: string
      statusReading: string
      statusSearching: string
      startingMcpServers: string
      mcpNeedsReauth: string
      mcpSignIn: string
      mcpStartupFailed: string
      mcpReauthenticating: string
      mcpReauthBadge: string
      mcpFailedBadge: string
      mcpReauthSuccess: string
      mcpReauthFailed: string
      runningInline: string
      waitingForWithElapsed: string
      exploringCode: string
      exploreCode: string
      codeExplored: string
      modelFallback: string
      permissionPreset: string
    }
    image: {
      copyImage: string
      copyPrompt: string
      copySource: string
      openFolder: string
      addToChat: string
      download: string
      saveAs: string
      copied: string
      promptCopied: string
      sourceCopied: string
      copyFailed: string
      downloaded: string
      downloadFailed: string
      savedAs: string
      saveAsFailed: string
      generatedIn: string
      noMetadata: string
      prompt: string
      warnings: string
      paramProvider: string
      paramModel: string
      paramSize: string
      paramAspectRatio: string
      paramReferenceImages: string
      edit: string
      compare: string
      compareSource: string
      compareResult: string
    }
    imageEditor: {
      edit: string
      exitEdit: string
      select: string
      pen: string
      rect: string
      ellipse: string
      line: string
      arrow: string
      text: string
      textPlaceholder: string
      marker: string
      mosaic: string
      strokeWidth: string
      color: string
      customColor: string
      undo: string
      redo: string
      clearAll: string
      save: string
      saveAs: string
      addToChat: string
      recognizingText: string
      recognizeText: string
      recognizedCount: string
      noTextRecognized: string
      redactAllText: string
      toggleOcrBoxes: string
      savedAttachment: string
      savedFile: string
      savedAs: string
      saveFailed: string
      addedToChat: string
    }
    imageAiEditor: {
      editWithAi: string
      toolSelect: string
      toolBrush: string
      toolEraser: string
      brushSize: string
      layers: string
      showLayer: string
      hideLayer: string
      markLayer: string
      layerEmpty: string
      close: string
      loading: string
      loadFailed: string
      namePlaceholder: string
      notePlaceholder: string
      notePlaceholderNamed: string
      actionDescribe: string
      actionColor: string
      actionExtract: string
      actionDelete: string
      discardTarget: string
      editTarget: string
      colorValue: string
      transformMoved: string
      resetTransform: string
      done: string
      cancelAdjust: string
      instructionPlaceholder: string
      removeBackground: string
      attachGuide: string
      sentToAgent: string
      changeMove: string
      changeResize: string
      changeRotate: string
      changeTransform: string
      changeRecolor: string
      changeDescribe: string
      changeRemove: string
      changeExtract: string
      changeMask: string
      unnamedTarget: string
      handoffFailed: string
      noChatInput: string
      noSession: string
    }
    worktree: {
      searchBranchesPlaceholder: string
      searchPlaceholder: string
      existingHeading: string
      createFromHeading: string
      attachToHeading: string
      detachAtHeading: string
      modeBranch: string
      modeAttach: string
      modeDetach: string
      baseBranchLabel: string
      branchNameLabel: string
      branchNamePlaceholder: string
      branchExists: string
      switchToAttach: string
      attachUnavailableMain: string
      attachUnavailableOther: string
      attachInfo: string
      detachInfo: string
      lazyHint: string
      detachedLabel: string
      attachedLabel: string
      fromLabel: string
      filesCount_one: string
      filesCount_other: string
      uncommittedStat: string
      cleanLabel: string
      titleActiveBranch: string
      titleActiveDetached: string
      titleCreateFrom: string
      titleAttachTo: string
      titleCreateBranch: string
      carryLocalChanges: string
      noMatches: string
      createFromLabel: string
      triggerCreateFrom: string
      triggerAttachTo: string
      triggerCreateBranch: string
      triggerActiveBranch: string
      triggerActiveDetached: string
      forkHeading: string
      forkInfo: string
      forkIncludesChanges: string
      forkButton: string
      handoffHeading: string
      handoffInfo: string
      handoffCarries: string
      handoffButton: string
      handoffSuccess: string
      handoffErrorNoChanges: string
      handoffErrorLocalDirty: string
      handoffErrorConflict: string
      handoffErrorNotWorktree: string
      handoffErrorGeneric: string
      assignHeading: string
      assignInfo: string
      assignPlaceholder: string
      assignButton: string
      assignSuccess: string
      assignErrorExists: string
      assignErrorCheckedOut: string
      assignErrorGeneric: string
      environment: string
      cloneHere: string
      needsUpgrade: string
      offline: string
      notAGitRepo: string
      noOrigin: string
      checkoutMissing: string
      checkoutHeading: string
      localCheckout: string
      modeLocal: string
      noneYet: string
    }
    git: {
      init: string
      initHint: string
      initSuccess: string
      initFailed: string
      unavailable: string
      unavailableHint: string
      fetch: string
      fetching: string
      fetchFailed: string
      tracking: string
      noBranches: string
      searchBranches: string
      createBranch: string
      localBranches: string
      sourceCheckoutFrom: string
      sourceHeader: string
      sourceGroupNodes: string
      sourceGroupRemotes: string
      sourceGroupGitHub: string
      syncSection: string
      syncSearch: string
      /** Second line of a sync row: source environment and how its tip compares. */
      syncBranchDetail: string
      /** The same branch does not exist yet. */
      syncStatusNew: string
      /** The other environment is ahead, and the commit count is unknown. */
      syncStatusAhead: string
      /** The other environment is one commit ahead of the same branch. */
      syncStatusAheadCount_one: string
      /** The other environment is this many commits ahead of the same branch. */
      syncStatusAheadCount_other: string
      /** The other environment is behind, and the commit count is unknown. */
      syncStatusBehind: string
      /** The other environment is one commit behind the same branch. */
      syncStatusBehindCount_one: string
      /** The other environment is this many commits behind the same branch. */
      syncStatusBehindCount_other: string
      /** The other environment has diverged from the same branch. */
      syncStatusDiverged: string
      /** The tip is not here yet, so the same branch cannot be compared. */
      syncStatusUpdate: string
      /** Create the selected tip as a new branch on this checkout. */
      syncCreateBranch: string
      /** Fast-forward this branch to the other environment's tip. */
      syncFastForward: string
      /** One line under the fast-forward button. */
      syncFastForwardHint: string
      /** The other environment's branch fast-forwards to this tip. */
      syncCatchUp: string
      /** One line under the catch-up button. */
      syncCatchUpHint: string
      /** Shown while a fast-forward or catch-up is running. */
      syncMoving: string
      /** Fast-forward finished. `source` is the other environment. */
      syncFastForwarded: string
      /** Catch-up finished. `source` is the environment whose branch moved. */
      syncCaughtUp: string
      /** The tips are no longer a fast-forward in either direction. */
      syncMoveRefused: string
      sourcePullRequests: string
      sourceOffline: string
      sourceNeedsUpgrade: string
      sourceGhUnavailable: string
      sourceSearchBranches: string
      sourceSearchPulls: string
      sourceLoading: string
      sourceFetching: string
      sourceEmpty: string
      sourceEmptyPulls: string
      sourceUnsupported: string
      sourceUnavailable: string
      sourceListFailed: string
      sourceRetry: string
      relationNew: string
      relationSame: string
      relationBehind: string
      relationUpdate: string
      relationAhead: string
      relationDiverged: string
      sourceCheckedOut: string
      sourceFork: string
      sourceLocalName: string
      sourceCarry: string
      sourceLocalDirtyHint: string
      sourceCreateAndCheckOut: string
      sourceSyncAndCheckOut: string
      sourceCheckOut: string
      sourceSyncOnly: string
      sourceCreateOnly: string
      sourceRunning: string
      sourceDiverged: string
      sourceOverwrite: string
      sourceSaveAs: string
      sourceSynced: string
      sourceUnchanged: string
      sourceCheckedOutToast: string
      sourceBackup: string
      sourceQuickSync: string
      sourceErrorExists: string
      sourceErrorConflict: string
      sourceErrorDetached: string
      sourceErrorNoCommits: string
      sourceErrorGeneric: string
      progressBundling: string
      progressDownloading: string
      progressUploading: string
      progressFetching: string
      progressApplying: string
      sourceCancelled: string
      sourceFetchedAt: string
      sourceFetchedNow: string
      sourceRefresh: string
      sourceFetchFailed: string
      remoteRef: string
      uninitialized: string
      initOn: string
    }
    botNotice: {
      learned: string
      tools: {
        title: string
        added: string
        failed: string
        mode: {
          instant: string
          live: string
          nextTurn: string
          rebuild: string
        }
      }
      notify: {
        title: string
        notSent: string
      }
      result: {
        completed: string
        error: string
        open: string
      }
      heartbeat: {
        quiet: string
        ran: string
      }
      voice: {
        title: string
        live: string
        durationLabel: string
        open: string
        emptyThread: string
      }
      changes: {
        added: string
        updated: string
        deprecated: string
        removed: string
      }
    }
    permission: {
      bot: {
        createTitle: string
        updateTitle: string
        deleteTitle: string
        runtime: string
        harnessDefault: string
        bypassWarning: string
        noProjects: string
        computer: {
          host: string
          sandbox: string
          sandboxGui: string
          remote: string
          comingSoon: string
        }
        emojiLabel: string
        emojiPlaceholder: string
        editAvatar: string
        namePlaceholder: string
        descriptionPlaceholder: string
        computerLocked: string
        computerOffline: string
        computerConnected: string
        addProject: string
        removeProject: string
        pickKnownProject: string
        browseFolder: string
        projectPathPlaceholder: string
        projectRemotePlaceholder: string
        soulPlaceholder: string
        widening: {
          projects: string
          computer: string
          permissionMode: string
          sandboxMode: string
        }
        fields: {
          name: string
          description: string
          avatar: string
          harnessId: string
          model: string
          effort: string
          permissionMode: string
          sandboxMode: string
          decisionModel: string
          options: string
          computer: string
          projects: string
          soul: string
        }
        modes: {
          default: string
          acceptEdits: string
          bypassPermissions: string
          plan: string
          dontAsk: string
          auto: string
          agent: string
        }
      }
      sandboxNetwork: string
      allowSandboxNetwork: string
      sandboxOverride: string
      networkAccess: string
      meshConfirm: string
      blockedPath: string
      inputHeading: string
      suggestionsHeading: string
      details: {
        action: string
        resources: string
        source: string
        toolInput: string
        metadata: string
        save: string
        externalDirectoryHint: string
        missingToolInput: string
        saveHint: string
      }
      scoped: {
        allowOnce: string
        remember: string
        rememberTitle: string
        confirmRemember: string
        rememberHint: string
        allResourcesHint: string
        technicalDetails: string
        patterns: string
        workingDirectory: string
        titles: {
          externalDirectory: string
          read: string
          edit: string
          list: string
          shell: string
          glob: string
          grep: string
          subagent: string
          webfetch: string
          websearch: string
          skill: string
          tool: string
        }
      }
      allow: string
      allowForSession: string
      decline: string
      deny: string
      denyReasonPlaceholder: string
      feedbackNewlineHint: string
      alwaysAllow: string
      /** device_control_confirm only — persists the grant for every session. */
      alwaysAllowDevice: string
      terminal: {
        run: string
        attach: string
        close: string
        /** A command on another mesh member; `host` is its name. */
        runOn: string
        attachOn: string
        /** Toggle row under Allow / Deny: opting in keeps the command rule for this chat session. */
        allowRuleForSession: string
        /** Toggle row under Allow / Deny: opting in stores the command rule for this project. */
        alwaysAllowRule: string
      }
      openUrl: string
      copyUrl: string
      reopenUrl: string
      waitingElicitation: string
      waitingElicitationHint: string
      sessionCleanupTitle: string
      sessionCleanupEmpty: string
      sessionCleanupDelete: string
      sessionCleanupCancel: string
      /** Group header when a cleanup id's project is no longer in recentFolders. */
      sessionCleanupUnknownProject: string
      /** automation_apply / automation_delete HITL */
      automationCreateTitle: string
      automationUpdateTitle: string
      automationDeleteTitle: string
      automationEmpty: string
      automationFieldName: string
      automationFieldSchedule: string
      automationFieldBot: string
      automationRunTargetHome: string
      automationRunTargetIsolated: string
      automationFieldAgent: string
      automationFieldEnabled: string
      automationFieldPrompt: string
      automationEnabledOn: string
      automationEnabledOff: string
      automationChangeFromTo: string
      /** The runtime editor's option rows (bot confirm card). */
      launchRuntime: {
        userDefault: string
        on: string
        off: string
        fields: {
          ultracode: string
          fastMode: string
          contextWindow: string
          mode: string
          agent: string
          agentPreset: string
          modelParams: string
        }
      }
    }
    /** Declarative forms (MCP elicitation, OpenAI extended forms). */
    inputRequest: {
      originAgent: string
      originWidget: string
      submitFailed: string
      tool: { waiting: string; submitted: string; cancelled: string; closed: string; failed: string }
    }
    schemaForm: {
      submit: string
      dismiss: string
      next: string
      back: string
      yes: string
      no: string
      progress: string
      hintSelect: string
      hintCancel: string
      unsupportedTitle: string
      unsupportedBody: string
      suggestions: string
      add: string
      addPlaceholder: string
      remove: string
      noResources: string
      addFiles: string
      addDirectory: string
      preview: string
      previewLoading: string
      previewEmpty: string
      previewBinary: string
      resourceError: string
      uriPlaceholder: string
      dateTimePlaceholder: string
      errors: {
        required: string
        type: string
        minLength: string
        maxLength: string
        pattern: string
        formatEmail: string
        formatUri: string
        formatDate: string
        formatDateTime: string
        minimum: string
        maximum: string
        integer: string
        minItems: string
        maxItems: string
        unique: string
        option: string
      }
    }
    devicePreview: {
      label: string
      expandedLabel: string
      hide: string
      expand: string
      shrink: string
    }
    computerUsePreview: {
      label: string
      hide: string
      focus: string
    }
    miniAppPreview: {
      label: string
      hide: string
      open: string
    }
    pictureInPicture: {
      restore: string
      restoreFailed: string
    }
    deviceLaunch: {
      badge: string
      title: string
      description: string
      collapsed: string
      running: string
      willBoot: string
      busy: string
      busyWarning: string
      approve: string
      deny: string
    }
    webmcpTrust: {
      badge: string
      title: string
      titleChanged: string
      collapsed: string
      description: string
      toolsHeading: string
      toolCount: string
      writerCount: string
      pageClaimHint: string
      readOnly: string
      writes: string
      toolChanged: string
      changedWarning: string
      trustSession: string
      trustAlways: string
      deny: string
    }
    computerUseGrant: {
      badge: string
      title: string
      description: string
      descriptionFor: string
      collapsed: string
      viaTool: string
      allowSession: string
      alwaysAllow: string
      deny: string
    }
    videoGenToolBlock: {
      label: string
      generating: string
      submitted: string
      rendering: string
      completed: string
      failed: string
      referenceMaterials: string
      firstFrame: string
      lastFrame: string
      referenceImages: string
      referenceVideos: string
      referenceAudio: string
      reference: string
      prompt: string
      provider: string
      model: string
      aspectRatio: string
      resolution: string
      duration: string
      fps: string
      seed: string
      generateAudio: string
      watermark: string
      cameraFixed: string
      on: string
      off: string
      warnings_one: string
      warnings_other: string
    }
    configConfirm: {
      title: string
      confirm: string
      deleteConfirm: string
      reject: string
      feedbackPlaceholder: string
      currentValue: string
      defaultOption: string
      clearedValue: string
      emptyValue: string
      modelCount: string
      secretPrivate: string
      secretBlankCreate: string
      secretBlankUpdate: string
    }
    sessionAgentsConfirm: {
      title: string
      subtitle: string
      defaultProvider: string
      workingDirectory: string
      peerProject: string
      /** Prefix before a clickable peer session title, e.g. "Work with:" */
      workWith: string
      /** Prefix before a handoff target, e.g. "Hand off to:" */
      handOffTo: string
      /** One-line explanation shown on handoff launches (one-way, sibling session). */
      handOffHint: string
      /** Tooltip of the target machine chip on a launch to another machine. */
      remoteMachine: string
      /** Chip when the target machine lacks the repository and will clone it. */
      remoteClone: string
      remoteCloneInto: string
      /** Tooltip of the base-ref chip: the child's new branch starts there. */
      remoteBranchFrom: string
      /** Warning: what of this checkout a child on another machine will not see. */
      remoteUnseenChanges: string
      /** Model slot of a launch on another machine: that machine's defaults apply. */
      remoteDefaultModel: string
      remoteModel: string
      /** Tooltip: the target runs a version that cannot list its models. */
      remoteCatalogUnsupported: string
      /** Tooltip: the target lists no models for this agent. */
      remoteNoModels: string
      remoteModelsLoading: string
      remoteModelsError: string
      remoteModelsRetry: string
      /** Warning: the agent asked for a model the target does not offer. */
      remoteModelUnavailable: string
      expandTask: string
      collapseTask: string
      hintSwitch: string
      reject: string
      approve: string
    }
    collaboration: {
      initialTask: string
      taskFrom: string
      taskTriggeredBy: string
      fromAgent: string
      toAgent: string
      taskNotification: string
      mailboxReady: string
      expandTask: string
      collapseTask: string
    }
    webhook: {
      payloadChip: string
      popoverTitle: string
      deliveryId: string
      receivedAt: string
      summary: string
      payload: string
      emptyPayload: string
    }
    schedules: {
      title: string
      recurring: string
      once: string
      autonomousLoop: string
    }
    askUser: {
      yourAnswer: string
      answered: string
      otherOption: string
      otherLabel: string
      noteLabel: string
      selectOptionPreview: string
      noteOptionalPlaceholder: string
      submit: string
      submitted: string
      hintSwitch: string
      hintNote: string
      hintSelect: string
      hintDismiss: string
      hintNewline: string
      dismiss: string
    }
    filesPreviewer: {
      counter: string
      previous: string
      next: string
      fullscreen: string
      close: string
      loading: string
      missing: string
      undecodable: string
      readFailed: string
      unpreviewableBinary: string
      unpreviewableTooLarge: string
      unpreviewableOutside: string
      retry: string
      tapToOpen: string
    }
    toolBlock: {
      bot: {
        listingBots: string
        readingBot: string
        listBots: string
        readBot: string
        botsListed: string
        botRead: string
        botCount: string
        main: string
        confirmingCreate: string
        confirmingUpdate: string
        createBot: string
        updateBot: string
        botCreated: string
        botUpdated: string
        confirmingDelete: string
        deleteBots: string
        botsDeleted: string
        reloadingTools: string
        reloadTools: string
        toolsReloaded: string
        toolsReloadPending: string
        noToolChanges: string
        requestingSecret: string
        requestSecret: string
        secretSaved: string
        secretExists: string
        behavior: {
          status: { streaming: string; action: string; done: string }
          logs: { streaming: string; action: string; done: string }
          test: { streaming: string; action: string; done: string }
          dry_run: { streaming: string; action: string; done: string }
          commit: { streaming: string; action: string; done: string }
          deploy: { streaming: string; action: string; done: string }
          rollback: { streaming: string; action: string; done: string }
          set_mode: { streaming: string; action: string; done: string }
          passedCount: string
          failedCount: string
          logCount: string
          pipelineLabel: string
        }
        fields: {
          harness: string
          description: string
          editedByUser: string
          mode: string
          added: string
          removed: string
          servers: string
          secretName: string
        }
      }
      runInBackground: string
      runInBackgroundShortcut: string
      backgroundTaskFailed: string
      nativeCode: {
        applyingPatch: string
        applyPatch: string
        patchApplied: string
        executingCode: string
        executeCode: string
        codeExecuted: string
        fileCount: string
        oneFile: string
        source: string
        output: string
      }
      enteredPlanMode: string
      readingWidgetGuidelines: string
      readWidgetGuidelines: string
      readingMiniAppGuide: string
      readMiniAppGuide: string
      readingMediaGuide: string
      readMediaGuide: string
      readingConfig: string
      readConfig: string
      readingManual: string
      readManual: string
      guideOverview: string
      applyingSettings: string
      appliedSettings: string
      settingsChangeRejected: string
      settingsChangeCancelled: string
      settingsChangeFailed: string
      settingsChangeCount: string
      configCreated: string
      configUpdated: string
      configDeleted: string
      generatingImage: string
      generatedImage: string
      generateImage: string
      image: {
        fields: {
          prompt: string
          provider: string
          model: string
          aspectRatio: string
          size: string
          referenceImages: string
          reference: string
        }
      }
      generatingVideo: string
      generatedVideo: string
      generateVideo: string
      listingMediaProviders: string
      listedMediaProviders: string
      listMediaProviders: string
      mediaProvidersMatched: string
      listingSpeechProviders: string
      listedSpeechProviders: string
      listSpeechProviders: string
      generatingSpeech: string
      generatedSpeech: string
      generateSpeech: string
      transcribingSpeech: string
      transcribedSpeech: string
      transcribeSpeech: string
      registeringMiniApp: string
      registeredMiniApp: string
      registerMiniApp: string
      updatingMiniAppTypes: string
      updatedMiniAppTypes: string
      updateMiniAppTypes: string
      previewingToolUi: string
      previewedToolUi: string
      previewToolUi: string
      reloadingMiniApp: string
      openingMiniApp: string
      openMiniApp: string
      openedMiniApp: string
      reloadedMiniApp: string
      reloadMiniApp: string
      listingWidgetTemplates: string
      listedWidgetTemplates: string
      listWidgetTemplates: string
      checkingVideoStatus: string
      checkVideoStatus: string
      settingUpMiniApp: string
      setUpMiniApp: string
      setupMiniApp: string
      setUpMiniAppFailed: string
      updateSettings: string
      createSettings: string
      deleteSettings: string
      readSettings: string
      readManualAction: string
      setupFields: {
        directory: string
        description: string
        appId: string
      }
      packing: string
      miniAppPacked: string
      generatingWidget: string
      generateWidget: string
      layoutControl: LayoutControlMessages
      suggestedTask: {
        suggestingTask: string
        suggestTask: string
        suggestedTask: string
        launch: string
        launched: string
        dismissed: string
        desktopOnly: string
        unavailable: string
        showPrompt: string
        hidePrompt: string
        agent: string
      }
      collab: {
        requestingCollaboration: string
        requestCollaboration: string
        collaborationRequested: string
        startingCollaborationSession: string
        collaborationSessionStarted: string
        sendingMessage: string
        messageSent: string
        retrievingMessages: string
        messagesRetrieved: string
        messageReceived: string
        /** Primary retrieve header: noun + past participle, with arrival count. */
        receivedMessageCount: string
        noMessages: string
        detachingSession: string
        detachSession: string
        sessionDetached: string
        agentCount: string
        messageCount: string
        /** Only shown when remaining > 0 (omit the usual zero). */
        remainingCount: string
        agentSession: string
        reused: string
        showFullMessage: string
        showLessMessage: string
        fields: {
          name: string
          model: string
          effort: string
          permission: string
          sandbox: string
          cwd: string
          role: string
          sessionId: string
          to: string
          from: string
          message: string
        }
      }
      /** project_list / session_list / session_search / session_read / session_cleanup — casing mirrors collab. */
      archive: {
        environmentsListed: string
        listingEnvironments: string
        listEnvironments: string
        environmentCount: string
        emptyEnvironments: string
        listingProjects: string
        projectsListed: string
        listProjects: string
        projectListFailed: string
        projectCount: string
        emptyProjects: string
        thisProject: string
        missingProject: string
        openProject: string
        listingSessions: string
        sessionsListed: string
        listSessions: string
        listFailed: string
        searchingSessions: string
        sessionSearch: string
        searchSessions: string
        hitsFound: string
        noHits: string
        searchFailed: string
        readingSessionMeta: string
        sessionMeta: string
        readSessionMeta: string
        readingUserMessages: string
        userMessages: string
        readUserMessages: string
        readingAssistantMessages: string
        assistantMessages: string
        readAssistantMessages: string
        readingConversation: string
        conversation: string
        readConversation: string
        readingToolIndex: string
        toolIndex: string
        readToolIndex: string
        readingToolDetail: string
        toolDetail: string
        readToolDetail: string
        readFailed: string
        previewingCleanup: string
        cleanupPreview: string
        hidingSessions: string
        sessionsHidden: string
        hideSessions: string
        settlingSessions: string
        sessionsSettled: string
        settleSessions: string
        unsettlingSessions: string
        sessionsUnsettled: string
        unsettleSessions: string
        unhidingSessions: string
        sessionsUnhidden: string
        unhideSessions: string
        confirmingDelete: string
        sessionsDeleted: string
        deleteSessions: string
        sessionsDeletedPartial: string
        deleteCancelled: string
        deleteRejected: string
        cleanupFailed: string
        sessionCount: string
        candidateCount: string
        partialDeleteSummary: string
        beforeDate: string
        thisChat: string
        pinned: string
        emptySessions: string
        emptyHits: string
        openSession: string
        deletedSection: string
        failedSection: string
        affectedSection: string
        candidatesSection: string
        wereCandidatesSection: string
        skippedPinnedSection: string
        pageHint: string
        taggingSession: string
        sessionTagged: string
        tagSession: string
        tagFailed: string
        fields: {
          title: string
          harness: string
          messages: string
          active: string
          model: string
          branch: string
          sessionId: string
          tool: string
          id: string
          input: string
          result: string
          tag: string
          sessions: string
        }
      }
      /** automation_list / automation_apply / automation_delete — casing mirrors collab. */
      automation: {
        listingAutomations: string
        automationsListed: string
        listAutomations: string
        readingAutomation: string
        automationDetail: string
        readAutomation: string
        listFailed: string
        empty: string
        automationCount: string
        automationCreated: string
        createAutomation: string
        automationUpdated: string
        updateAutomation: string
        enableAutomation: string
        disableAutomation: string
        deleteAutomations: string
        confirmingCreate: string
        confirmingUpdate: string
        confirmingEnable: string
        confirmingDisable: string
        automationEnabled: string
        automationDisabled: string
        createFailed: string
        updateFailed: string
        enableFailed: string
        disableFailed: string
        createCancelled: string
        updateCancelled: string
        enableCancelled: string
        disableCancelled: string
        createRejected: string
        updateRejected: string
        enableRejected: string
        disableRejected: string
        confirmingDelete: string
        automationsDeleted: string
        automationsDeletedPartial: string
        nothingDeleted: string
        deleteCancelled: string
        deleteRejected: string
        deleteFailed: string
        partialDeleteSummary: string
        deletedSection: string
        failedSection: string
        enabled: string
        disabled: string
        runTargetHome: string
        runTargetIsolated: string
        fields: {
          name: string
          schedule: string
          status: string
          prompt: string
          agent: string
          runTarget: string
        }
      }
      webhook: {
        listingWebhooks: string
        webhooksListed: string
        listWebhooks: string
        readingWebhook: string
        webhookDetail: string
        readWebhook: string
        empty: string
        webhookCount: string
        confirmingCreate: string
        confirmingUpdate: string
        confirmingEnable: string
        confirmingDisable: string
        webhookCreated: string
        webhookUpdated: string
        webhookEnabled: string
        webhookDisabled: string
        createWebhook: string
        updateWebhook: string
        enableWebhook: string
        disableWebhook: string
        confirmingDelete: string
        webhooksDeleted: string
        webhooksDeletedPartial: string
        nothingDeleted: string
        deleteWebhooks: string
        partialDeleteSummary: string
        deletedSection: string
        failedSection: string
        enabled: string
        disabled: string
        fields: {
          name: string
          methods: string
          path: string
          targets: string
          status: string
          url: string
        }
      }
      dismissed: string
      denied: string
      error: string
      running: string
      runningInline: string
      timedOut: string
      outputFileExpired: string
      commandPanel: string
      noOutput: string
      moreFilesChanged_one: string
      moreFilesChanged_other: string
      editDiffUnavailable: string
      collapse: string
      moreLines_one: string
      moreLines_other: string
      showFullCommand: string
      collapseCommand: string
      showFullOutput: string
      collapseOutput: string
      outputLines_one: string
      outputLines_other: string
      /** The `*_run` block all three platforms share: a goal pursued across segments. */
      run: {
        goal: string
        steps_one: string
        steps_other: string
        running: string
        failed: string
        interrupted: string
        reason: {
          uncertain: string
          risky: string
          'no-progress': string
          budget: string
          capability: string
          unknown: string
        }
        answer: {
          abort: string
          accept: string
          continue: string
          choice: string
          text: string
          handed: string
          goal: string
        }
        outcome: {
          worked: string
          didnt: string
          unknown: string
        }
      }
      browser: {
        memory: typeof interactionMemoryEn
        navigate: string
        navigating: string
        open: string
        opening: string
        close: string
        closing: string
        snapshot: string
        snapshotting: string
        query: string
        querying: string
        inspect: string
        inspecting: string
        screenshot: string
        screenshotting: string
        click: string
        clicking: string
        hover: string
        hovering: string
        type: string
        typing: string
        press: string
        pressing: string
        scroll: string
        scrolling: string
        scrollDown: string
        scrollUp: string
        drag: string
        dragging: string
        select: string
        selecting: string
        waitFor: string
        waitingFor: string
        evaluate: string
        evaluating: string
        tabs: string
        listingTabs: string
        profiles: string
        listingProfiles: string
        resize: string
        resizing: string
        networkStart: string
        recordingNetwork: string
        networkStop: string
        collectingNetwork: string
        networkWait: string
        waitingForRequest: string
        networkBody: string
        loadingResponseBody: string
        cookies: string
        readingCookies: string
        uploadFile: string
        uploadingFile: string
        download: string
        downloading: string
        downloaded: string
        downloadBackground: string
        downloadBackgroundHint: string
        downloadSaveTo: string
        downloadSaved: string
        downloadSaveFailed: string
        downloadPath: string
        downloadSize: string
        downloadMime: string
        downloadUrl: string
        downloadProgress: string
        listDownloads: string
        listingDownloads: string
        listDownloadsEmpty: string
        downloadStateCompleted: string
        downloadStateProgressing: string
        downloadStateCancelled: string
        downloadStateInterrupted: string
        emulate: string
        emulating: string
        mock: string
        mocking: string
        actionList: string
        listingActions: string
        actionSave: string
        savingAction: string
        actionDo: string
        doingAction: string
        act: string
        acting: string
        toolsList: string
        listingPageTools: string
        toolsCall: string
        callingPageTool: string
        run: string
        running: string
        runActions_one: string
        runActions_other: string
        runPaused: string
        runDone: string
        runAborted: string
        pageToolsListed_one: string
        pageToolsListed_other: string
        pageToolsEmpty: string
        pageToolArguments: string
        elements_one: string
        elements_other: string
        matches_one: string
        matches_other: string
        tabsCount_one: string
        tabsCount_other: string
        requests_one: string
        requests_other: string
        cookiesCount_one: string
        cookiesCount_other: string
        downloads_one: string
        downloads_other: string
        actions_one: string
        actions_other: string
        notFound: string
        viewport: string
        screenshotUnavailable: string
        code: string
        result: string
        mockUrl: string
        mockStatus: string
        mockContentType: string
        mockBody: string
      }
      computer: {
        run: string
        running: string
        runActions_one: string
        runActions_other: string
        scrollUp: string
        scrollDown: string
        runPaused: string
        runDone: string
        runAborted: string
        memory: typeof interactionMemoryEn
        apps: string
        listingApps: string
        focus: string
        focusing: string
        launch: string
        launching: string
        snapshot: string
        snapshotting: string
        zoom: string
        zooming: string
        query: string
        querying: string
        search: string
        searching: string
        expand: string
        expanding: string
        inspect: string
        inspecting: string
        act: string
        acting: string
        click: string
        clicking: string
        type: string
        typing: string
        press: string
        pressing: string
        scroll: string
        scrolling: string
        drag: string
        dragging: string
        movePointer: string
        movingPointer: string
        waitFor: string
        waitingFor: string
        screenshot: string
        screenshotUnavailable: string
        json: string
        section: {
          tree: string
          raw: string
        }
        field: {
          app: string
          window: string
          nodes: string
          omitted: string
          matches: string
          outcome: string
          waitStatus: string
          mode: string
          state: string
        }
        nodesCount_one: string
        nodesCount_other: string
        appsCount_one: string
        appsCount_other: string
        windowsCount_one: string
        windowsCount_other: string
        matchesCount_one: string
        matchesCount_other: string
        outcome: {
          worked: string
          didnt: string
          unknown: string
        }
        waitStatus: {
          preexisting: string
          verified: string
          failed: string
        }
      }
      terminal: {
        list: { streaming: string; action: string; done: string }
        run: { streaming: string; action: string; done: string }
        attach: { streaming: string; action: string; done: string }
        close: { streaming: string; action: string; done: string }
        snapshot: { streaming: string; action: string; done: string }
        act: { streaming: string; action: string; done: string }
        waitFor: { streaming: string; action: string; done: string }
        tabCount_one: string
        tabCount_other: string
        waitGone: string
        waitIdle: string
        waitExited: string
        actions: {
          typed: string
          pressed: string
          raw: string
          resized: string
          waited: string
        }
        reasons: {
          command_exited: string
          user_took_over: string
          held_by_other_session: string
        }
        revealTab: string
      }
      device: {
        run: string
        runRunning: string
        runActions_one: string
        runActions_other: string
        swipeUp: string
        swipeDown: string
        runPaused: string
        runDone: string
        runAborted: string
        memory: typeof interactionMemoryEn
        list: string
        listing: string
        boot: string
        booting: string
        alreadyRunning: string
        requestControl: string
        requestingControl: string
        release: string
        releasing: string
        configure: string
        configuring: string
        releaseOutcome: {
          shutdown: string
          detached: string
        }
        deviceCount_one: string
        deviceCount_other: string
        noDevices: string
        recentlyUsed: string
        alreadyControlled: string
        controlled: string
        busy: string
        running: string
        stopped: string
        snapshot: string
        snapshotting: string
        query: string
        querying: string
        search: string
        searching: string
        inspect: string
        inspecting: string
        act: string
        acting: string
        tap: string
        tapping: string
        doubleTap: string
        doubleTapping: string
        longPress: string
        longPressing: string
        swipe: string
        swiping: string
        pinch: string
        pinching: string
        press: string
        pressing: string
        type: string
        typing: string
        pressKey: string
        pressingKey: string
        rotate: string
        rotating: string
        showKeyboard: string
        showingKeyboard: string
        hideKeyboard: string
        hidingKeyboard: string
        waitFor: string
        waitingFor: string
        screenshot: string
        screenshotUnavailable: string
        json: string
        moving: string
        movingHint: string
        truncated: string
        matchesCount_one: string
        matchesCount_other: string
        outcome: {
          worked: string
          didnt: string
          unknown: string
        }
        waitStatus: {
          preexisting: string
          verified: string
          timeout: string
        }
      }
      reportFindings: {
        title: string
        reporting: string
        findingCount_one: string
        findingCount_other: string
        noFindings: string
        failureScenario: string
        levelHint: string
        level: {
          low: string
          medium: string
          high: string
          xhigh: string
          max: string
        }
        verdict: {
          confirmed: string
          plausible: string
        }
        outcome: {
          fixed: string
          skipped: string
          noChangeNeeded: string
        }
      }
      listAgents: {
        listing: string
        listAgents: string
        agentsListed: string
        none: string
        truncated_one: string
        truncated_other: string
        group: {
          subagents: string
          peers: string
          others: string
        }
        count: {
          subagents_one: string
          subagents_other: string
          peers_one: string
          peers_other: string
          others_one: string
          others_other: string
          agents_one: string
          agents_other: string
        }
        status: {
          running: string
          waiting: string
          idle: string
          offline: string
          unknown: string
        }
      }
      manageTask: {
        managing: string
        manageTask: string
        taskManaged: string
        listing: string
        listTasks: string
        tasksListed: string
        checkingStatus: string
        checkStatus: string
        statusChecked: string
        stopping: string
        stopTask: string
        taskStopped: string
        sendingInput: string
        sendInput: string
        inputSent: string
        none: string
        runningCount_one: string
        runningCount_other: string
        truncatedLines_one: string
        truncatedLines_other: string
        noLogOutput: string
        inputLabel: string
        status: {
          running: string
          done: string
          error: string
          cancelled: string
          unknown: string
        }
      }
      swarm: {
        readingBoard: string
        readBoard: string
        boardRead: string
        postingMessage: string
        postMessage: string
        messagePosted: string
        waiting: string
        swarmWait: string
        waited: string
      }
      manageSubagents: {
        managing: string
        manageSubagents: string
        subagentsManaged: string
        listing: string
        listSubagents: string
        subagentsListed: string
        listingPeers: string
        listPeers: string
        peersListed: string
        stopping: string
        stopSubagents: string
        subagentsStopped: string
        stoppingAll: string
        stopAllSubagents: string
        allSubagentsStopped: string
        none: string
        noneToKill: string
        activeCount_one: string
        activeCount_other: string
        stoppedCount_one: string
        stoppedCount_other: string
        targetCount_one: string
        targetCount_other: string
        stoppedRolesLabel: string
        targetsLabel: string
        state: {
          running: string
          waiting: string
          idle: string
          canceling: string
          errored: string
          unknown: string
        }
      }
      schedule: {
        scheduling: string
        schedule: string
        scheduled: string
        settingTimer: string
        setTimer: string
        timerSet: string
        schedulingCron: string
        scheduleCron: string
        cronScheduled: string
        promptLabel: string
        taskLabel: string
        conditionLabel: string
        conditionAny: string
        daemonBadge: string
        exactBadge: string
        maxIterations_one: string
        maxIterations_other: string
      }
      defineSubagent: {
        defining: string
        defineSubagent: string
        subagentDefined: string
        capabilitiesLabel: string
        systemPromptLabel: string
        capWriteTools: string
        capMcpTools: string
        capSubagentTools: string
        capReadOnly: string
      }
      mcpResource: {
        listing: string
        listResources: string
        resourcesListed: string
        reading: string
        readResource: string
        resourceRead: string
        none: string
        resourceCount_one: string
        resourceCount_other: string
        offloadedTo: string
        mediaContent: string
        binarySkipped: string
      }
      mcpAppTools: {
        toolsList: string
        listingTools: string
        toolsListed_one: string
        toolsListed_other: string
        toolsEmpty: string
        toolsCall: string
        arguments: string
        result: string
      }
    }
    workflow: {
      running: string
      elapsed: string
      agentState: string
      phase: string
      toolCalls: string
      tokens: string
      transcriptUnavailable: string
      transcriptUnavailableEmpty: string
      agentStatus: {
        done: string
        running: string
        failed: string
        stopped: string
        queued: string
      }
    }
    subagent: {
      spawning: string
      runningInBackground: string
      running: string
      done: string
      failed: string
      stopped: string
      diagnostic: string
      output: string
      prompt: string
      title: string
      notFound: string
      openFullView: string
      noActivity: string
      retrying: string
    }
    advisor: {
      title: string
      reviewing: string
      reviewed: string
      redacted: string
      error: string
    }
    orchestrator: {
      executor: string
      statusReport: string
      handoffToExecutor: string
      handingOffToExecutor: string
      handoffToPlanner: string
      handingBackToPlanner: string
      planLabel: string
      reportLabel: string
    }
    codexCollab: {
      openFullView: string
      backToMain: string
    }
    codexCommands: {
      resetDesc: string
      loginDesc: string
      logoutDesc: string
      reviewDesc: string
      compactDesc: string
      planDesc: string
      addDirDesc: string
      providerDesc: string
      mcpDesc: string
    }
    addDir: {
      nextTurn: string
      errors: {
        duplicate: string
        notFound: string
        notDirectory: string
        sameAsProject: string
        sameRepo: string
        tooMany: string
        saveFailed: string
      }
    }
    providerPopup: {
      title: string
      addProvider: string
      willSwitchAfterStreaming: string
    }
    mcpPopup: {
      title: string
      liveBadge: string
      probeBadge: string
      empty: string
      emptyHint: string
      manageInSettings: string
      refresh: string
      noActiveSession: string
      errorBadge: string
      authBadge: string
      authenticate: string
      initProgress: string
    }
    apiRetry: {
      retrying: string
      retryingNoMax: string
      exhausted: string
      failed: string
      tryAgain: string
    }
    messageTime: {
      today: string
      yesterday: string
    }
    sleeping: string
    compaction: {
      compacted: string
      compacting: string
      failed: string
      triggerAuto: string
      triggerManual: string
      showHistory: string
      hideHistory: string
    }
    slashCommand: {
      groupCommands: string
      groupSkills: string
    }
    mentionPopup: {
      groupCollaborators: string
      groupCapabilities: string
      groupSessions: string
      groupDesktopApps: string
      groupAgents: string
      groupMiniApps: string
      groupFiles: string
      capabilityComputer: string
      capabilityBrowser: string
      capabilityWidget: string
      capabilitySession: string
      groupSessionProjects: string
      groupRecentSessions: string
      noSessions: string
      noRecentSessions: string
      hintSelectSession: string
      hintCompleteProject: string
      hintTypeTitle: string
      loadingSessions: string
      capabilityEnvironment: string
      capabilityBot: string
      capabilityMemory: string
      capabilityProject: string
      sectionBots: string
      sectionMemory: string
      sectionProjects: string
      emptyBots: string
      emptyMemory: string
      emptyProjects: string
      hintSelectBot: string
      hintSelectMemory: string
      hintSelectProject: string
      groupEnvironments: string
      noEnvironments: string
      noEnvironmentTargets: string
      hintSelectEnvironment: string
      hintTypeEnvironment: string
      hintNavigate: string
      hintClose: string
      loadingEnvironments: string
      capabilityAgentEnvironment: string
      groupAgentEnvironments: string
      noAgentEnvironmentTargets: string
      agentEnvironmentsFailed: string
      noAgentsOnEnvironment: string
      agentEnvironmentCount: string
      hintOpenEnvironment: string
      hintSelectAgent: string
      environmentCliNode: string
      environmentRemoteDesktop: string
      environmentLocal: string
      environmentConnected: string
      environmentConnecting: string
      environmentOffline: string
      environmentNeedsUpgrade: string
      capabilityGit: string
      capabilityGh: string
      groupGitKinds: string
      groupGitBranches: string
      groupGitCommits: string
      groupGitWorktrees: string
      groupGitTags: string
      groupGitIssues: string
      groupGitPrs: string
      gitKindBranch: string
      gitKindCommit: string
      gitKindWorktree: string
      gitKindTag: string
      gitKindIssue: string
      gitKindPr: string
      gitKindBranchHint: string
      gitKindCommitHint: string
      gitKindWorktreeHint: string
      gitKindTagHint: string
      gitKindIssueHint: string
      gitKindPrHint: string
      gitPickKind: string
      gitNeedQueryShort: string
      ghNeedQueryShort: string
      gitCurrent: string
      gitStateOpen: string
      gitStateClosed: string
      gitStateMerged: string
      gitStateDraft: string
      gitNotRepoHint: string
      gitUnsupportedHint: string
      ghUnavailableHint: string
      recheckCapabilities: string
      gitLoadError: string
      noGitKinds: string
      noGitRefs: string
      noGhItems: string
      noGitBranches: string
      noGitCommits: string
      noGitWorktrees: string
      noGitTags: string
      noGitIssues: string
      noGitPrs: string
      hintCompleteGitKind: string
      hintSelectGitRef: string
      hintTypeGitQuery: string
      mcpSearching: string
      mcpNoMatches: string
      mcpSearchFailed: string
      mcpUnavailable: string
      mcpIncomplete: string
      mcpSentContent: string
      mcpSentTruncated: string
      mcpSentLinkOnly: string
      mcpPreviewContent: string
      mcpPreviewTruncated: string
      mcpPreviewLinkOnly: string
      mcpPreviewLoading: string
      mcpPreviewFailed: string
      loadingGitRefs: string
      disabled: string
      computerUseDisabledHint: string
      browserDisabledHint: string
    }
    linkSafety: {
      openExternal: string
      copyLink: string
      copied: string
      openLink: string
      openInApp: string
      openInAppHint: string
    }
    browser: {
      addressPlaceholder: string
      previewLabel: string
      previewExpandedLabel: string
      previewHide: string
      previewExpand: string
      previewShrink: string
      screenshotCopied: string
      screenshotFailed: string
      quickAnnotate: string
      quickAnnotateWithScreenshot: string
      copyText: string
      addTextToChat: string
      addImageToChat: string
      copyImage: string
      copyImageAddress: string
      saveImage: string
      imageSaved: string
      imageSaveFailed: string
      openLinkNewTab: string
      openLinkExternal: string
      copyLink: string
      inspect: string
      annotateEnter: string
      annotateExit: string
      annotating: string
      annotateElement: string
      annotateRegion: string
      annotationCount_one: string
      annotationCount_other: string
      annotatePlaceholder: string
      annotateConfirm: string
      annotateCancel: string
      annotateScreenshot: string
      styleColor: string
      styleBackground: string
      styleSize: string
      styleWeight: string
      styleRadius: string
      stylePadding: string
      searchFor: string
      bookmark: string
      bookmarkEdit: string
      bookmarkAdded: string
      bookmarkName: string
      bookmarkUrl: string
      bookmarkNoFolder: string
      bookmarkRemove: string
      bookmarkDone: string
      bookmarks: string
      openExternal: string
      screenshot: string
      profileBot: string
      profileBotHint: string
      profileUserDefault: string
      profileAgentDefault: string
      profilePrivate: string
      profileSwitch: string
      profileLockedHint: string
      profileManage: string
      loopbackTarget: string
      loopbackThisComputer: string
      loopbackOffline: string
      loopbackUnavailable: string
      loopbackHint: string
      zoom: string
      zoomIn: string
      zoomOut: string
      zoomReset: string
      newFolder: string
      newFolderName: string
      renameFolder: string
      folderNamePlaceholder: string
      folderExists: string
      removeFromFolder: string
      noBookmarks: string
      deleteFolder: string
      emptyFolder: string
      insecureTitle: string
      insecureBody: string
      insecureDetails: string
      insecureHide: string
      insecureAdvanced: string
      insecureProceed: string
      insecureBack: string
      insecureReasonExpired: string
      insecureReasonName: string
      insecureReasonAuthority: string
      insecureReasonGeneric: string
      downloads: string
      downloadsEmpty: string
      downloadsClear: string
      downloadsClearItem: string
      downloadCancel: string
      downloadOpen: string
      downloadShowInFolder: string
      downloadCancelled: string
      downloadFailed: string
      downloadCompleted: string
    }
    reasoning: {
      thinking: string
      thinkingSeconds: string
      thought: string
      thoughtSeconds: string
    }
    mermaid: {
      label: string
      error: string
    }
  }
  resources: {
    sectionUser: string
    sectionProject: string
    agents: {
      title: string
      subtitle: string
      empty: string
      emptyHint: string
    }
    skills: {
      title: string
      subtitleClaude: string
      subtitleCodex: string
      empty: string
      emptyHintClaude: string
      emptyHintCodex: string
      install: string
      selectFile: string
      deleteTitle: string
      deleteDescSuffix: string
      deleting: string
      delete: string
      deleteTooltip: string
      previewToggle: string
      sourceToggle: string
      hideFromAgent: string
      showToAgent: string
      disabled: string
      builtin: string
      plugin: string
      readonly: string
    }
    providers: {
      title: string
      subtitleClaude: string
      subtitleCodex: string
      subtitleUnified: string
      activateFor: string
      enabled: string
      subscriptions: string
      apiPlatforms: string
      disabled: string
      selectHint: string
      defaultImageProviderLabel: string
      defaultImageProviderDescription: string
      defaultImageProviderAuto: string
      add: string
      addCustom: string
      addKey: string
      newKey: string
      others: string
      keyCount_one: string
      keyCount_other: string
      accountCount_one: string
      accountCount_other: string
      accountPlan: string
      accountEmail: string
      accountOrg: string
      accountSignIn: string
      accountNotSignedIn: string
      accountLoading: string
      claudeAccountsTitle: string
      claudeSignInAccount: string
      claudePendingAccount: string
      claudeIdentityUnavailable: string
      accountUsageUnavailable: string
      claudeSigningIn: string
      claudeAddAccount: string
      claudeSignOutAccount: string
      claudeAccountAdded: string
      claudeAccountAddFailed: string
      codexNeedsProject: string
      keyNameDuplicate: string
      deleteKeyTitle: string
      deleteKeyDescription: string
      setDefault: string
      default: string
      defaultLabelClaude: string
      defaultLabelCodex: string
      defaultLabelAntigravity: string
      defaultLabelDeepseek: string
      defaultDescClaude: string
      defaultDescCodex: string
      empty: string
      emptyHint: string
      updateAvailable: string
      official: string
      useForTitle: string
      useForClaude: string
      useForCodex: string
      useForImage: string
      useForVideo: string
      useForTts: string
      useForAsr: string
      getKey: string
      apiKeys: string
      keyLabel: string
      keyNameConflict: string
      notSet: string
      customName: string
      platformName: string
      refreshIcon: string
      baseUrl: string
      relayHint: string
      draftDiscoverHint: string
      discoverModelsDone: string
      relayDetected: string
      relayDetectedNamed: string
      relayKindNewApi: string
      relayKindOneApi: string
      relayKindSub2api: string
      relayKindOpenaiCompatible: string
      apiKey: string
      formats: string
      capabilities: string
      familyAnthropic: string
      familyOpenai: string
      familyGoogle: string
      familyVolcengine: string
      familyNewapi: string
      familyElevenlabs: string
      familyTypesafe: string
      enableEndpoint: string
      endpointDisabledHint: string
      endpointSharedWith: string
      protocolAnthropicMessages: string
      protocolOpenaiChatCompletion: string
      protocolOpenaiResponses: string
      protocolOpenaiImages: string
      protocolOpenaiAudio: string
      protocolOpenaiVideo: string
      protocolArkImages: string
      endpointRoute: string
      protocolArkVideo: string
      protocolNewapiVideo: string
      protocolGoogleGenerative: string
      protocolGoogleVideo: string
      protocolElevenlabsAudio: string
      protocolTypesafeSystemone: string
      protocolOpenaiDecisions: string
      protocolGoogleDecisions: string
      taskChat: string
      taskImage: string
      taskVideo: string
      taskTts: string
      taskAsr: string
      taskDecision: string
      defaultKeyName: string
      advanced: string
      claudeBaseUrl: string
      capabilitiesNeedKey: string
      capabilitiesPerKeyHint: string
      selectModel: string
      modelNone: string
      oneMillionHint: string
    }
    providerDialog: {
      addTitle: string
      addDescription: string
      editDescription: string
      name: string
      namePlaceholder: string
      keyName: string
      keyNamePlaceholder: string
      apiKey: string
      getApiKey: string
      envShow: string
      envHide: string
      advancedShow: string
      advancedHide: string
      baseUrl: string
      addVariable: string
      pasteEnv: string
      applyPaste: string
      environmentVariables: string
      modelMapping: string
      modelMappingPick: string
      modelMappingManual: string
      imageCapability: string
      mediaModels: string
      addModel: string
      modelIdPlaceholder: string
      modelNamePlaceholder: string
      bucketDefault: string
      bucketSubagent: string
      testing: string
      fetchingModels: string
      chatProbing: string
      connected: string
      connectedAll: string
      connectionFailed: string
      unknownError: string
      noAgentConfig: string
      test: string
      testEndpoint: string
      save: string
      delete: string
      sync: string
      syncTitle: string
      syncDescription: string
      syncNoChanges: string
      syncSupportedAgentsAdded: string
      syncExtraEnvSection: string
      syncModelEnvSection: string
      syncBaseUrlSection: string
      syncEmptyPlaceholder: string
      syncApply: string
      models: {
        title: string
        count: string
        search: string
        refresh: string
        released: string
        knowledge: string
        maxOutput: string
        priceIn: string
        priceOut: string
        empty: string
        noEntry: string
        copied: string
        all: string
        chat: string
        image: string
        video: string
        tts: string
        asr: string
        decision: string
        vision: string
        tools: string
        reasoning: string
        enabledGroup: string
        disabledGroup: string
        lockedHint: string
        addCustom: string
        customGroup: string
        usedFor: string
        endpointFor: string
        add: string
        duplicate: string
        deleteCustom: string
        editModel: string
        discover: string
        discoverError: string
        discoverEmpty: string
        discoverTruncated: string
        discoveredGroup: string
        enableAllDiscovered: string
        disableAllDiscovered: string
      }
    }
    mcp: {
      title: string
      subtitle: string
      add: string
      refresh: string
      library: string
      statusDisabled: string
      statusConnecting: string
      statusFailed: string
      toolsCount_one: string
      toolsCount_other: string
      empty: string
      emptyHintClaude: string
      emptyHintCodex: string
      emptyHintDsh: string
      claudeAiTitle: string
      claudeAiFetching: string
      claudeAiEmpty: string
      tools: string
      noToolsConnected: string
      noToolsDisabled: string
      noToolsDisconnected: string
      toolPermission: {
        label: string
        hint: string
        default: string
        allow: string
        ask: string
        deny: string
      }
      form: {
        title: string
        paste: string
        pasteTooltip: string
        name: string
        namePlaceholder: string
        type: string
        command: string
        commandPlaceholder: string
        args: string
        argsPlaceholder: string
        env: string
        url: string
        urlPlaceholder: string
        headers: string
        scope: string
        scopeUser: string
        scopeProject: string
        verifying: string
        adding: string
        add: string
        verified: string
        verificationFailed: string
        addFailed: string
        dshNameInvalid: string
        clipboardInvalid: string
        clipboardFailed: string
        tabManual: string
        tabBundle: string
      }
      libraryView: {
        title: string
        empty: string
        added: string
        addCount: string
        adding: string
        deleteButton: string
        deleteTitle: string
        deleteDescription: string
        deleting: string
        delete: string
      }
      detail: {
        authTitle: string
        authDescription: string
        authorizing: string
        authorize: string
        configuration: string
        edit: string
        commandLabel: string
        argsLabel: string
        environmentLabel: string
        urlLabel: string
        headersLabel: string
        uninstallTitle: string
        uninstallDescription: string
        confirmQuestion: string
        confirm: string
        uninstall: string
        bundleBadge: string
        bundleReveal: string
      }
      bundle: {
        installButton: string
        dropToInstall: string
        dropZoneTitle: string
        dropZoneHint: string
        notMcpbFile: string
        installed: string
        dialogTitle: string
        dialogDescription: string
        readingBundle: string
        cannotRead: string
        warningHeader: string
        replaceExistingSameVersion: string
        replaceExistingDifferentVersion: string
        toolsSection: string
        promptsSection: string
        toolsGenerated: string
        scopeLabel: string
        scopeUser: string
        scopeProject: string
        scopeHint: string
        configurationSection: string
        sensitiveBadge: string
        requiredField: string
        cancel: string
        install: string
        installing: string
      }
    }
    plugins: {
      title: string
      subtitleClaude: string
      subtitleCodex: string
      tabPublic: string
      tabPersonal: string
      directorySearchPlaceholder: string
      unavailableNamed: string
      installNamed: string
      uninstallPlugin: string
      pluginActions: string
      emptyPersonal: string
      emptyPersonalHint: string
      emptyDirectory: string
      directoryError: string
      directorySignedOut: string
      directoryExpired: string
      searching: string
      loadMore: string
      remoteInstallUnavailable: string
      remoteDirectoryHint: string
      tabMarketplace: string
      tabInstalled: string
      emptyMarketplace: string
      emptyMarketplaceHintClaude: string
      emptyMarketplaceHintCodex: string
      emptyInstalled: string
      emptyInstalledHintClaude: string
      emptyInstalledHintCodex: string
      updateAvailable: string
      updateAll: string
      updating: string
      update: string
      loading: string
      searchPlaceholder: string
      searchNoMatch: string
      marketplaceEmpty: string
      addMarketplace: string
      addMarketplaceTitle: string
      addMarketplaceDesc: string
      addMarketplaceSourceLabel: string
      addMarketplaceSourcePlaceholder: string
      addMarketplaceSourceHint: string
      addMarketplaceScopeLabel: string
      removeMarketplace: string
      removeMarketplaceTitle: string
      removeMarketplaceDesc: string
      add: string
      adding: string
      removing: string
      scope: {
        user: string
        project: string
      }
      marketplaceScope: {
        user: string
        project: string
        local: string
        official: string
      }
      detail: {
        apps: string
        needsAuth: string
        install: string
        skills: string
        disabled: string
        screenshots: string
        overview: string
        metadata: string
        capabilities: string
        mcpServers: string
        links: string
        website: string
        privacy: string
        terms: string
        starterPrompts: string
        developer: string
        category: string
        version: string
        byDeveloper: string
        noFiles: string
        selectResource: string
        emptyFolder: string
        referencedScripts: string
      }
      capability: {
        commands: string
        agents: string
        skills: string
        hooks: string
        mod: string
        mcp: string
        other: string
      }
      modsActive: string
      toggleEnabled: string
      toggleFailed: string
      installFailed: string
      mods: {
        title: string
        hooks: string
        calls: string
        reviewing: string
        unavailable: string
        toolApproval: string
        promptSubmit: string
      }
      options: {
        title: string
        save: string
        saved: string
        saveFailed: string
        sensitive: string
      }
    }
    hooks: {
      title: string
      subtitle: string
      add: string
      empty: string
      emptyHint: string
      applyNote: string
      entryCount_one: string
      entryCount_other: string
      deleteTitle: string
      deleteDescription: string
      scope: {
        user: string
        project: string
        local: string
      }
      types: {
        command: string
        prompt: string
        agent: string
        http: string
        mcp_tool: string
      }
      editor: {
        titleNew: string
        titleEdit: string
        subtitle: string
        advanced: string
        eventGroup: {
          common: string
          more: string
        }
        fields: {
          scope: string
          event: string
          matcher: string
          matcherHint: string
          type: string
          command: string
          shell: string
          shellAuto: string
          async: string
          asyncHint: string
          asyncRewake: string
          asyncRewakeHint: string
          prompt: string
          promptHint: string
          model: string
          url: string
          headers: string
          headersHint: string
          allowedEnvVars: string
          allowedEnvVarsHint: string
          mcpServer: string
          mcpTool: string
          mcpInput: string
          mcpInputHint: string
          ifHint: string
          timeout: string
          statusMessage: string
          once: string
          onceHint: string
        }
      }
      errors: {
        commandRequired: string
        promptRequired: string
        urlRequired: string
        mcpToolRequired: string
        invalidTimeout: string
        headersJson: string
        toolInputJson: string
      }
    }
    codexHooks: {
      title: string
      subtitle: string
      readOnlyNote: string
      empty: string
      emptyHint: string
      source: {
        user: string
        project: string
        managed: string
        plugin: string
        unknown: string
      }
    }
    schedule: {
      label: string
      timePicker: string
      simple: string
      advanced: string
      preset: {
        once: string
        hourly: string
        daily: string
        weekly: string
        monthly: string
        manual: string
      }
      manual: string
      dayOfMonth: string
      addTime: string
      addCron: string
      timesCount: string
      onceCount: string
      cronsCount: string
      pickDate: string
      atMinute: string
      pastHour: string
      time: string
      cronExpression: string
      nextRuns: string
      days: {
        mon: string
        tue: string
        wed: string
        thu: string
        fri: string
        sat: string
        sun: string
      }
    }
    automation: {
      editTitle: string
      createTitle: string
      editDescription: string
      createDescription: string
      executionEnvironment: string
      environmentUnavailable: string
      name: string
      namePlaceholder: string
      provider: string
      prompt: string
      promptPlaceholder: string
      enabled: string
      enabledOn: string
      enabledOff: string
      searchPlaceholder: string
      emptyList: string
      noMatches: string
      filterByStatus: string
      webhookTrigger: string
      webhooksCount: string
      triggersCount: string
      status: string
      deleteConfirmTitle: string
      deleteConfirmDescription: string
      webhookSectionTitle: string
      webhookUrl: string
      webhookUrlHint: string
      copyWebhookUrl: string
      relayConnected: string
      relayOffline: string
      webhookRemoteUnconfigured: string
      webhookRelayUnconfigured: string
      webhookRelayUnsupported: string
      webhookMintFailed: string
      webhookLocalIdHint: string
      webhookScript: string
      webhookScriptLines: string
      webhookEditScript: string
      webhookSaveScript: string
      webhookMethods: string
      webhookCooldownSeconds: string
      webhookConcurrency: string
      webhookConcurrencySkip: string
      webhookConcurrencyQueueLatest: string
      webhookSecrets: string
      webhookSecretNamePlaceholder: string
      webhookSecretValuePlaceholder: string
      webhookAddSecret: string
      webhookGenerateSecret: string
      webhookSaveSecret: string
      webhookDeleteSecret: string
      webhookSecretNotConfigured: string
      webhookSecretInvalidName: string
      webhookSecretSaveFailed: string
      webhookNotFound: string
      webhookSaveFirstForSecrets: string
      agentSettingsShow: string
      agentSettingsHide: string
      select: string
      defaultValue: string
      fullAccess: string
      readOnly: string
      approveForMe: string
      defaultDesc: string
      fullAccessDesc: string
      readOnlyDesc: string
      approveForMeDesc: string
      model: string
      effort: string
      permission: string
      sandbox: string
      reasoning: string
      save: string
      create: string
      confirmCreate: string
      defaultName: string
      createdToast: string
      savedToast: string
      deletedToast: string
      worktreeLazyHint: string
      nextRun: string
      runStartedToast: string
    }
    remote: {
      title: string
      subtitle: string
      enableLabel: string
      enableDescription: string
      pairNewDevice: string
      pairNewPhone: string
      pairNewDesktop: string
      stepScan: string
      stepCode: string
      copyLink: string
      linkCopied: string
      codePrompt: string
      deviceNameLabel: string
      deviceNameHint: string
      confirming: string
      confirm: string
      codeError: string
      sessionExpired: string
      alreadyPaired: string
      paired: string
      noPaired: string
      online: string
      lastSeen: string
      neverConnected: string
      needsRepair: string
      needsRepairHint: string
      remove: string
      customRelay: string
      deployCloudflare: string
      checking: string
      test: string
      relayConnected: string
      relayUnreachable: string
      relayHint: string
      statusRelay: string
      statusLan: string
      statusLanActive: string
      statusLanInactive: string
      statusRelayConnected: string
      statusRelayDisconnected: string
    }
    apps: {
      title: string
      loading: string
      empty: string
      emptyHint: string
      noTools: string
      toolCount_one: string
      toolCount_other: string
      sections: { personal: string; project: string }
      preapprovalTitle: string
      preapprovalDescription: string
      noAppTools: string
      permissions: string
      uninstallTitle: string
      uninstallDescription: string
      uninstallDevDescription: string
      confirmQuestion: string
      confirm: string
      uninstall: string
      uninstalled: string
      uninstallFailed: string
      authorBy: string
      readOnly: string
      readWrite: string
      network: string
      dropHint: {
        left: string
        right: string
        top: string
        bottom: string
        center: string
      }
    }
    devAppLibrary: {
      toggleButton: string
      title: string
      addNew: string
      loading: string
      empty: string
      emptyHint: string
      added: string
      addFailed: string
      installedHere: string
      missingBadge: string
      orphanBadge: string
      installScopeUser: string
      installScopeProject: string
      revealSource: string
      installTo: string
      scopeUser: string
      scopeProject: string
      scopeProjectNone: string
      installCount: string
      installing: string
      installedCount: string
      noProjectSelected: string
      removeButton: string
      removeTitle: string
      removeDescription: string
      removeCascadeLabel: string
      remove: string
      removing: string
      removedCount: string
    }
  }
  widget: {
    save: {
      title: string
      updateTitle: string
      description: string
      namePlaceholder: string
      descriptionPlaceholder: string
      scopeProject: string
      scopeUser: string
      scopeProjectHint: string
      scopeUserHint: string
      staticHint: string
      confirm: string
      saved: string
      failed: string
    }
  }
  mcpApp: {
    removeContext: string
    contextFields_one: string
    contextFields_other: string
    loading: string
    activate: string
    activateHint: string
    activateToLoad: string
    activateTooltip: string
    loadFailed: string
    resultOverLimit: string
    authRequired: string
    retry: string
    reloaded: string
    restart: string
    unknownOutcome: string
    toolDetails: string
    openInPanel: string
    deny: string
    sendMessage: string
    nonTextBlocks: string
    send: string
    restored: string
    authenticate: string
    revoked: string
    unknown: string
    approveMessage: string
    approveNewMessage: string
    newConversation: string
    nonText: string
    approveOpenFile: string
    downloadMessage: string
    allow: string
    inline: string
    fullscreen: string
    pip: string
    shownInPanel: string
    shownInPip: string
    openWith: string
    superOnePreview: string
    openWithApp: string
    openFileFailed: string
    fullscreenOnly: string
    closed: string
    approveAppTool: string
    alwaysAllow: string
    appToolPrompt: string
    readOnlyBadge: string
    destructiveBadge: string
    openWorldBadge: string
    idempotentBadge: string
    schemaUnverified: string
    openApp: string
    openAppFailed: string
    noEntrypointApps: string
    discoverApps: string
    incompleteApps: string
    mcpAppsSection: string
  }
  generatedMedia: {
    title: string
    list: string
    previous: string
    next: string
    item: string
    image: string
    video: string
    pending: string
    unavailable: string
    openImage: string
  }
  beforeAfter: {
    title: string
    before: string
    after: string
    sliderLabel: string
    expand: string
    close: string
    loading: string
    unavailable: string
    loadImages: string
  }
  mediaPlayer: {
    play: string
    pause: string
    seek: string
    mute: string
    unmute: string
    volume: string
    moreOptions: string
    playbackSpeed: string
    normalSpeed: string
    enterFullscreen: string
    exitFullscreen: string
    showLyrics: string
    hideLyrics: string
    untitledAudio: string
    pathCopied: string
    addFrameToChat: string
    frameCaptureFailed: string
  }
  filePreview: {
    loadFailed: string
    loadFailedHint: string
    tooLarge: string
    binary: string
    readOnly: string
    revertChange: string
    diffAdded: string
    diffModified: string
    diffDeleted: string
    office: {
      loading: string
      failed: string
      zoomIn: string
      zoomOut: string
      fitWidth: string
      fitPage: string
      resetZoom: string
      previousSlide: string
      nextSlide: string
      goToSlide: string
      thumbnails: string
      slideCount: string
      sheetCount: string
      oneSheet: string
      save: string
      saving: string
      saveFailed: string
      undo: string
      redo: string
      bold: string
      italic: string
      underline: string
      previewOnly: string
    }
  }
  tooltips: {
    toggleSidebar: string
    minimizeWindow: string
    maximizeWindow: string
    restoreWindow: string
    closeWindow: string
    moveChatLeft: string
    moveChatRight: string
    toggleActivityPanel: string
    toggleBotPanel: string
    maximizeActivityPanel: string
    restoreActivityPanel: string
    muteTab: string
    unmuteTab: string
    toggleTerminal: string
    closeBrowser: string
    closeMiniApp: string
    returnToPanel: string
    expandToPlainText: string
    expandView: string
    collapseView: string
    save: string
    newAutomation: string
    newSession: string
    folderNotFound: string
    rewind: string
    fork: string
    collapsePermission: string
    worktree: string
    local: string
    createWorktreeFrom: string
    mermaidPreview: string
    mermaidSource: string
    copyCode: string
    runBash: string
    runBashNeedsProject: string
    runBashIncomplete: string
    copyImage: string
    copyTable: string
    transposeTable: string
    restoreTable: string
    expand: string
    fastMode: string
    ultracode: string
    ultracodeHint: string
    selectModel: string
    thinkingEffort: string
    effortFromEnv: string
    reasoningEffort: string
    exitPlanMode: string
    reload: string
    openDevTools: string
    devTools: string
    saveAsHtml: string
    copyPlan: string
    close: string
    fullscreen: string
    unsavedChanges: string
    maximize: string
    sessionGrid: string
  }
  usageGauge: {
    claudeTitle: string
    refreshUsage: string
    codexTitle: string
    windowFallback: string
    noUsageInfo: string
    switchAccount: string
    allAccounts: string
    accountCount: string
    currentSession: string
    otherAccount: string
    fiveHours: string
    weekly: string
    percentLeft: string
    resetsSoon: string
    resetsIn: string
    extraUsage: string
    creditBalance: string
    resetCredits: string
    resetCreditDefault: string
    resetCreditExpires: string
    resetNow: string
    resetting: string
    lifetimeTokens: string
    peakDaily: string
    streak: string
    threadTokens: string
    estimatedCredits: string
    updating: string
    updatedJustNow: string
    updatedMinutesAgo: string
    updatedHoursAgo: string
    updatedDaysAgo: string
    forecast: { safe: string; eta: string; learning: string; idle: string; stale: string; exhausted: string; warning: string }
    rateLimit: {
      approaching: string
      limited: string
      percentUsed: string
      resetsAt: string
    }
    toast: {
      reset: string
      nothingToReset: string
      noCredit: string
      alreadyRedeemed: string
      unknown: string
    }
  }
  storageSettings: {
    title: string
    description: string
    unreadable: string
    optimizeFailed: string
    reveal: string
    clear: string
    clearUnused: string
    compact: string
    compacting: string
    confirmTitle: string
    compactResult: string
    vacuumSkipped: string
    eventRows: string
    lastCompact: string
    unused: string
    totalLabel: string
    optimizableSpace: string
    occupiedSpace: string
    optimize: string
    optimizing: string
    optimizeFreed: string
    optimizeResult: string
    optimizeVacuumSkipped: string
    retiredAntigravity: string
    sections: { database: string; browser: string; node: string; sync: string; cache: string; runtimes: string }
    worktrees: {
      section: string
      measuring: string
      unreadable: string
      empty: string
      inUse: string
      inUseDescription_one: string
      inUseDescription_other: string
      botCheckouts: string
      botCheckoutsDescription_one: string
      botCheckoutsDescription_other: string
      detached: string
      uncommitted: string
      remove: string
      removeUnused: string
      removed_one: string
      removed_other: string
      removeFailed_one: string
      removeFailed_other: string
      confirmTitle_one: string
      confirmTitle_other: string
      confirm: string
      confirmDirty: string
    }
    archivedProjects: {
      section: string
      loading: string
      unreadable: string
      empty: string
      sessionsCount: string
      purgeAll: string
      purgeOne: string
      purged_one: string
      purged_other: string
      confirmTitle_one: string
      confirmTitle_other: string
      confirm: string
    }
    categories: {
      chatDatabase: { label: string; description: string }
      backup: { label: string; description: string }
      recoveryLeftovers: { label: string; description: string }
      browserHttpCache: { label: string; description: string }
      browserCodeCache: { label: string; description: string }
      browserSiteData: { label: string; description: string }
      nodeEventLog: { label: string; description: string }
      syncAttachments: { label: string; description: string }
      syncMedia: { label: string; description: string }
      appCache: { label: string; description: string }
      cursorSdk: { label: string; description: string }
      harnessRuntimes: { label: string; description: string }
      logs: { label: string; description: string }
    }
    confirms: {
      deleteBackups: string
      deleteLeftovers: string
      clearSiteData: string
      clearSyncAttachments: string
      clearSyncMedia: string
      clearUnusedHarness: string
      clearRetiredAntigravity: string
      clearLogs: string
    }
  }
  review: {
    title: string
    scopes: {
      turn: string
      session: string
      workspace: string
      uncommitted: string
      unstaged: string
      staged: string
      committed: string
      branch: string
    }
    layout: {
      auto: string
      autoLabel: string
      split: string
      unified: string
      toggleFiles: string
    }
    preparing: string
    loadingPatch: string
    prevSection: string
    nextSection: string
    section: string
    binaryMetadata: string
    turnLabel: string
    filesCount: string
    filesCountOne: string
    filterFiles: string
    noFilesMatch: string
    empty: {
      turn: string
      noTurns: string
      session: string
      workspace: string
      notRepo: string
      selectFile: string
      binaryFile: string
      emptyPatch: string
    }
    badges: {
      concurrent: string
      toolFallback: string
      staged: string
      unstaged: string
      untracked: string
    }
    actions: {
      refresh: string
      openFile: string
      expandAll: string
      collapseAll: string
      wordWrap: string
      richPreview: string
      addComment: string
      commentPlaceholder: string
      saveComment: string
      cancel: string
      edit: string
      delete: string
      sendComments: string
      commentsQueued: string
      confirm: string
    }
    lsp: {
      cmdClickHint: string
      ctrlClickHint: string
      noDefinition: string
      loadingHover: string
    }
    error: {
      loadFailed: string
      retry: string
    }
  }
  globalSearch: {
    title: string
    triggerLabel: string
    triggerPlaceholder: string
    placeholder: string
    clear: string
    noResults: string
    emptyHint: string
    searchEnvironment: string
    searchTag: string
    scopes: {
      all: string
      sessions: string
      files: string
      settings: string
      bots: string
    }
    filters: {
      allEnvironments: string
      allProjects: string
      currentProject: string
      smartScope: string
      clearEnvironment: string
      clearProject: string
      selectedCount: string
      activeFilters: string
      expandBadgeHint: string
      clear: string
      clearAll: string
      currentTag: string
      selectedTab: string
      emptySelected: string
      emptySelectedHint: string
      emptyGroup: string
    }
    help: {
      envOption: string
      projectOption: string
      exampleEnv: string
      exampleProject: string
      exampleCombined: string
    }
    completion: {
      flags: string
      environments: string
      projects: string
      envFlagHint: string
      projectFlagHint: string
    }
    groups: {
      recentSessions: string
      sessions: string
      sessionContent: string
      files: string
      bots: string
      botMessages: string
      settings: string
    }
    hints: {
      navigate: string
      open: string
      switchScope: string
      close: string
      complete: string
      dismiss: string
      enterFilter: string
      toggleFilter: string
      removeFilter: string
      switchFilterGroup: string
      exitFilter: string
    }
  }
  webhooks: {
    title: string
    defaultName: string
    searchPlaceholder: string
    automationsColumn: string
    emptyList: string
    noMatches: string
    sourceMissing: string
    scriptOnly: string
    automationCount: string
    automationsCount: string
    automationsTitle: string
    automationsLabel: string
    noTargetsShort: string
    removeAutomation: string
    addAutomation: string
    addTargetShort: string
    searchAutomations: string
    noAvailableAutomations: string
    openFolder: string
    handlerEmpty: string
    nameLabel: string
    namePlaceholder: string
    toggleEnabled: string
    secretConfiguredRemote: string
    deleteConfirmTitle: string
    deleteConfirmDescription: string
    descriptionLabel: string
    descriptionPlaceholder: string
    rotateUrl: string
    rotateUrlTooltip: string
    rotateUrlConfirmTitle: string
    rotateUrlConfirmDescription: string
    timeoutMs: string
    tabScripts: string
    tabHandler: string
    tabTests: string
    tabLogs: string
    handlerTitle: string
    saveScript: string
    saveFileFailed: string
    unpublishedChanges: string
    fileHint: string
    noSecrets: string
    removeSecretName: string
    clearSecret: string
    addSecret: string
    dryRunTitle: string
    runTest: string
    headersJsonLabel: string
    bodyLabel: string
    headersMustBeObject: string
    invalidHeadersJson: string
    httpErrorStatus: string
    responseBody: string
    simulatedTriggers: string
    consoleLogs: string
    logsTitle: string
    noLogs: string
    logRequest: string
    logResponse: string
    logHeaders: string
    logResponseHeaders: string
    logQuery: string
    logBody: string
    logEmptyBody: string
    logReason: string
    logTriggeredTargets: string
    loadingMoreLogs: string
    verificationTitle: string
    verifierPresetLabel: string
    verifierSecret: string
    selectSecret: string
    verifierHeader: string
    verifierHeaderHint: string
    verifierPrefix: string
    verifierEncoding: string
    verifierTolerance: string
    verifierEmpty: string
    verifierFileHint: string
    verifierPreset: {
      none: string
      github: string
      stripe: string
      slack: string
      shopify: string
      linear: string
      'standard-webhook': string
      bearer: string
      'header-token': string
      'hmac-sha256': string
      custom: string
    }
  }
}

export const en: Messages = {
  mediaComposer: mediaComposerEn,
  meshDevices: meshDevicesEn,
  grokAuth: {
    title: "Grok Account",
    signedOut: "Not Signed In",
    signedIn: "Signed In",
    signedOutHint: "Already signed in with Grok Build? Refresh to connect.",
    signIn: "Sign In",
    refresh: "Refresh",
    checking: "Checking…",
    starting: "Preparing Sign-in…",
    waiting: "Waiting for Browser Sign-in…",
    openBrowser: "Open Browser",
    cancel: "Cancel",
    haveCode: "Have a Login Code?",
    codeLabel: "Login Code",
    submit: "Submit Code",
    verifying: "Verifying Your Account…",
    failed: "Could Not Sign In",
    retry: "Try Again",
    unavailable: "Grok Build Is Not Installed",
    installHint: "Install Grok Build, then refresh.",
    apiKey: "API Key Configured",
    browserError: "Could not open the browser. Please try again.",
    unknownError: "Unable to reach Grok Build. Please try again.",
  },
  antigravityAuth: {
    title: "Antigravity Accounts",
    multiDescription: "Manage multiple isolated Antigravity accounts and choose which one to use per chat.",
    cliAccountLabel: "Local CLI Account",
    defaultAccount: "Default",
    setDefault: "Set as Default",
    addAccount: "Add Account",
    createAccount: "Create Account",
    configureAccount: "Configure",
    removeAccount: "Remove",
    accountLabel: "Account Name",
    accountLabelPlaceholder: "e.g. Work Google, Personal, Vertex Prod",
    methodLabel: "Authentication Method",
    methods: {
      oauthPersonal: "Google Account (OAuth)",
      oauthBusiness: "Gemini Enterprise (OAuth + GCP)",
      geminiApiKey: "Gemini API Key",
      agentPlatform: "Vertex AI / Agent Platform",
    },
    signedOut: "Not Signed In",
    signedIn: "Signed In",
    signIn: "Sign In",
    signOut: "Sign Out",
    refresh: "Refresh",
    starting: "Preparing Sign-in…",
    waiting: "Waiting for Google Sign-in…",
    openBrowser: "Open Browser",
    cancel: "Cancel",
    codeLabel: "Paste the authorization code or callback URL from Google",
    codePlaceholder: "4/0A... or https://antigravity.google/oauth-callback?...",
    haveCallback: "Remote session? Paste callback URL",
    callbackLabel: "Redirect Callback URL",
    callbackPlaceholder: "http://localhost:.../auth/callback?code=...&state=...",
    submitCallback: "Complete Sign-in",
    verifying: "Verifying Your Account…",
    failed: "Antigravity Account Error",
    apiKeyLabel: "API Key",
    apiKeyPlaceholder: "Enter Gemini or Vertex AI API key…",
    apiKeySaved: "API key saved",
    clearApiKey: "Clear Key",
    gcpProjectLabel: "GCP Project ID",
    gcpProjectPlaceholder: "my-gcp-project",
    gcpLocationLabel: "GCP Location",
    gcpLocationPlaceholder: "us-central1",
    saveConfig: "Save",
    configSaved: "Antigravity account saved",
    browserError: "Could not open the browser. Please try again.",
    unknownError: "Unable to reach Antigravity runtime. Please try again.",
  },
  activity: {
    launcher: {
      browser: 'Browser',
      terminal: 'Terminal',
      device: 'Device',
      botHome: 'Bot Home',
      botSettings: 'Bot Settings',
      roomHome: 'Group Home',
    },
    tabs: {
      summary: 'Open Tabs',
      terminal_one: '{{count}} Terminal',
      terminal_other: '{{count}} Terminals',
      browser_one: '{{count}} Browser Tab',
      browser_other: '{{count}} Browser Tabs',
      device_one: '{{count}} Device',
      device_other: '{{count}} Devices',
      file_one: '{{count}} File',
      file_other: '{{count}} Files',
      miniapp_one: '{{count}} Mini App',
      miniapp_other: '{{count}} Mini Apps',
      trajectory_one: '{{count}} Trajectory',
      trajectory_other: '{{count}} Trajectories',
      sideChat_one: '{{count}} Side Chat',
      sideChat_other: '{{count}} Side Chats',
      toolPreview_one: '{{count}} Tool Preview',
      toolPreview_other: '{{count}} Tool Previews',
      mcpApp_one: '{{count}} MCP App',
      mcpApp_other: '{{count}} MCP Apps',
      modPane_one: '{{count}} Mod Pane',
      modPane_other: '{{count}} Mod Panes',
      other_one: '{{count}} Tab',
      other_other: '{{count}} Tabs',
      hint: {
        terminal: 'A terminal opened for this session.',
        browser: 'A browser tab opened for this session.',
        device: 'A device opened for this session.',
        file: 'A file open in the activity panel.',
        miniapp: 'A mini app open in the activity panel.',
        trajectory: "This session's trajectory.",
        sideChat: 'A temporary chat branched from this session.',
        toolPreview: 'A mini app tool UI rendered from sample data. Actions are recorded and do not run the tool.',
        mcpApp: 'An MCP app open in the activity panel.',
        modPane: 'A mod pane opened for this session.',
        other: 'Another activity panel tab.',
      },
    },
    miniAppDevServer: 'Hot reloading from {{url}}',
    toolPreview: {
      title: 'Tool UI Preview',
      empty: 'No tool UI preview is open. The agent renders one with miniapp_dev_preview.',
      phase: { intercept: 'Intercept', result: 'Result', standalone: 'Standalone' },
      running: 'Running',
      width: '{{width}} px wide',
      eventsTitle: 'Recorded Events',
      eventsHint: 'Submit, cancel, and close are recorded here; the tool does not run.',
      event: { submit: 'Submit', cancel: 'Cancel', close: 'Close' },
    },
    device: {
      title: 'Device',
      refresh: 'Refresh',
      checking: 'Checking the local device environment…',
      unsupportedTitle: 'No Device Platform Is Available',
      unsupportedDetail: 'Install Xcode or the Android SDK to use this panel.',
      waitingForFrame: 'Waiting for the device preview…',
      home: 'Home',
      back: 'Back',
      appSwitch: 'Recent Apps',
      lock: 'Lock',
      volumeDown: 'Volume Down',
      volumeUp: 'Volume Up',
      showSoftwareKeyboard: 'Show Software Keyboard',
      hideSoftwareKeyboard: 'Hide Software Keyboard',
      rotateLeft: 'Rotate Left',
      rotateRight: 'Rotate Right',
      hingeAngle: 'Hinge Angle',
      fold: 'Fold',
      tent: 'Tent',
      unfold: 'Unfold',
      laptop: 'Laptop',
      viewMode: 'View Mode',
      resetView: 'Reset View',
      modelFailed: 'The 3D model could not be loaded.',
      keyboardInput: 'Device keyboard input',
      detach: 'Disconnect Preview',
      terminate: 'Shut Down Device',
      environment: {
        title: 'Device Environment',
        refresh: 'Refresh Settings',
        bodyColor: 'Body Color',
        appearance: 'Appearance',
        light: 'Light',
        dark: 'Dark',
        textSize: 'System Text Size',
        textSizeExtraSmall: 'Extra Small',
        textSizeSmall: 'Small',
        textSizeMedium: 'Medium',
        textSizeDefault: 'Default',
        textSizeLarge: 'Large',
        textSizeExtraLarge: 'Extra Large',
        textSizeExtraExtraLarge: 'Very Large',
        textSizeAccessibilityMedium: 'Accessibility Medium',
        textSizeAccessibilityLarge: 'Accessibility Large',
        textSizeAccessibilityExtraLarge: 'Accessibility XL',
        textSizeAccessibilityExtraExtraLarge: 'Accessibility XXL',
        textSizeAccessibilityExtraExtraExtraLarge: 'Accessibility XXXL',
        unknown: 'Current value unavailable',
        location: 'Simulated Location',
        latitude: 'Latitude',
        longitude: 'Longitude',
        setLocation: 'Set Location',
        clearLocation: 'Clear Location',
        locationUnreadable: 'Current location cannot be read from this simulator.',
        posture: 'Fold Posture',
        postureUnreadable: 'Current posture cannot be read from the emulator console.',
        applied: 'Command applied. Refresh to read available settings.',
      },
      allowControl: 'Allow Control',
      detached: 'Preview disconnected. The device is still running.',
      terminated: 'The device has been shut down.',
      screenshot: 'Screenshot',
      recordStart: 'Record Screen',
      recordStop: 'Stop Recording',
      recording: 'Recording…',
      captureSaved: 'Saved {{name}}.',
      showInFinder: 'Show in Finder',
      preview: {
        title: 'Preview Quality',
        resolution: 'Resolution',
        frameRate: 'Frame Rate',
        native: 'Native',
        unlimited: 'Unlimited',
        captureNote: 'Screenshots and recordings always use the native display.',
      },
      picker: {
        placeholder: 'Choose a Device',
        launch: 'Launch',
        attach: 'Connect',
        running: 'Running Now',
        recent: 'Recent',
        busy: 'In use',
        empty: 'No available device was found.',
        launching: 'Launching the device…',
        stepModel: 'Model',
        stepVersion: 'System Version',
        create: 'New Simulator',
        createName: 'Name',
        createConfirm: 'Create',
        creating: 'Creating…',
        createEmpty: 'No simulator runtime is installed. Add one in Xcode.',
        cancel: 'Cancel',
      },
      setup: {
        add: 'Add Device…',
        iosSimulator: {
          label: 'iOS Simulator',
          xcodeMissing: {
            title: 'Xcode Is Required',
            body: 'Simulators are created by Xcode’s command line tools, which this machine does not have.\nInstall Xcode and open it once to finish its own setup, then come back and refresh.',
            action: 'Get Xcode',
          },
        },
        androidEmulator: {
          label: 'Android Emulator',
          ready: {
            title: 'Create an Android Emulator',
            body: 'SuperOne runs the emulators you already have, but making a new one means choosing a system image and possibly downloading it — that is Android Studio’s job.\nOpen Device Manager, click +, then refresh this panel.',
            action: 'Open Android Studio',
          },
          sdkMissing: {
            title: 'The Android SDK Is Missing',
            body: 'No SDK was found in ANDROID_HOME, ANDROID_SDK_ROOT, or the default location.\nInstalling Android Studio installs the SDK along with it.',
            action: 'Get Android Studio',
          },
          emulatorMissing: {
            title: 'The Emulator Package Is Missing',
            body: 'This machine has adb but not the emulator, so a connected phone works while emulators cannot start.\nIn Android Studio, open SDK Manager → SDK Tools and tick “Android Emulator”.',
            action: 'Open Android Studio',
          },
        },
        androidPhone: {
          label: 'Android Phone',
          ready: {
            title: 'Connect an Android Phone',
            body: 'On the phone: Settings → About phone → tap “Build number” seven times, then Developer options → USB debugging.\nPlug it in, approve the prompt on its screen, and refresh this panel.',
            action: 'Developer Options Guide',
          },
          sdkMissing: {
            title: 'adb Is Required',
            body: 'Talking to a phone needs adb, which ships in the Android SDK’s platform-tools.\nInstalling Android Studio installs it along with the SDK.',
            action: 'Get Android Studio',
          },
        },
        iphoneMirroring: {
          label: 'iPhone Mirroring',
          ready: {
            title: 'Mirror a Real iPhone',
            body: 'macOS mirrors a nearby iPhone into a window of its own. Keep the phone locked and close by, and approve the pairing once — you only do this the first time.\nOnce it connects, the iPhone appears in this menu like any other device. Its window can then sit out of the way; SuperOne reads it where it is.',
            action: 'Open iPhone Mirroring',
          },
          tooOld: {
            title: 'iPhone Mirroring Is Not Available',
            body: 'This feature needs macOS 15 or later on a Mac with Apple silicon or a T2 chip, and the app is not present on this system.',
            action: 'Read Apple’s Guide',
          },
        },
      },
    },
  },
  chatDshPreset: {
    label: 'Mode',
    locked: 'The mode is fixed once a session has run a turn.',
    presets: {
      standard: {
        name: 'Standard',
        description:
          'Full-featured coding agent with file editing, shell, file and web search, skills, planning, goals, subagents, and workflows.',
      },
      ptc: {
        name: 'PTC',
        description:
          'All Standard capabilities, with tools exposed as a TypeScript API so the model can compose multi-step operations in one sandboxed program.',
      },
      minimal: {
        name: 'Minimal',
        description:
          'Minimal coding agent with a single persistent shell tool.',
      },
      cordis: {
        name: 'Creator',
        description:
          'Create custom agent presets with all Standard capabilities plus runtime inspection, plugin experimentation, and preset authoring guidance.',
      },
    },
  },
  chatModelSelector: {
    model: 'Model',
    models: 'Models',
    effort: 'Effort',
    provider: 'Provider',
    defaultProvider: 'Default',
    searchPlaceholder: 'Search models...',
    searchTooltip: 'Search models',
    closeSearch: 'Close search',
    refreshModels: 'Refresh models',
    noModelsFound: 'No models found',
    noModels: 'No models',
    handOffTo: 'Hand Off to New Session',
    handOffToDescription: 'Keeps all collaborators.',
    handOffToCurrent: 'Current',
    handOffToBusy: 'Wait until this session is idle to hand off',
    handOffToContinued: 'Already handed off to a new session',
  },
  sideChat: {
    title: 'Side Chat',
    ephemeralNotice: 'Side chats are temporary. This conversation cannot be recovered once you close the tab or quit the app.',
    commandDesc: 'Open a temporary side chat branched from this conversation',
    openingToast: 'Opening side chat…',
    unavailable: "This session can't open a side chat.",
    closeConfirm: {
      title: 'Close this side chat?',
      body: 'Side chat cannot be recovered once you close this tab.',
      action: 'Confirm Close',
      dontAsk: "Don't ask again",
    },
    replaceConfirm: {
      title: 'Replace the open side chat?',
      body: 'Only one side chat can be open at a time. The current one is discarded and cannot be reopened.',
      action: 'Replace',
    },
  },
  swarmBoard: {
    title: 'Swarm Board',
    live: 'Live',
    idle: 'Idle',
    emptyTitle: 'No Swarm active in this session',
    emptyHint: 'Start a /swarm session to see the overview, live message board, members, and collaboration graph.',
    tabs: {
      overview: 'Overview',
      board: 'Board',
      members: 'Members',
      graph: 'Graph',
    },
    overview: {
      goal: 'Goal',
      tasksDone: '{{done}} of {{total}} tasks done',
      threads: 'Threads',
      done: 'Done',
      inProgress: 'In progress',
      theTeam: 'The Team',
      coordinator: 'Coordinator',
      all: 'All',
    },
    board: {
      searchPlaceholder: 'Search',
      allSenders: 'All',
      latest: 'Latest',
      newDivider: 'New',
      noMessages: 'No board messages yet.',
    },
    members: {
      searchPlaceholder: 'Search members',
      active: 'Active',
      standingBy: 'Standing by',
      killed: 'Stopped',
      coordinator: 'Coordinator',
      working: 'Working',
      waiting: 'Waiting',
    },
    graph: {
      hive: 'Hive',
      mentions: 'Mentions',
      other: 'Other',
      tasksDoneLegend: 'Tasks done',
      messageSentLegend: 'Message just sent',
      waitingOnLegend: 'Waiting on',
      postsOver: '{{count}} posts over {{duration}}',
    },
  },
  trajectory: {
    title: 'Trajectory',
    toolbarAria: 'Trajectory toolbar',
    search: 'Search Trajectory',
    searchPlaceholder: 'Search',
    refresh: 'Reload the Log',
    noMatches: 'No records match this search.',
    expandTurns: 'Expand Turns',
    collapseTurns: 'Collapse Turns',
    expandCalls: 'Expand Calls',
    collapseCalls: 'Collapse Calls',
    turn: 'Turn {{turn}}',
    turnCounts: '{{steps}} steps · {{calls}} calls',
    betweenTurns: 'Between Turns',
    loadEarlier: 'Load earlier records',
    recordRange: '{{first}}–{{last}} of {{total}}',
    timeline: 'Timeline',
    resetZoom: 'Show the whole session',
    segmentAria: 'Timeline segmentation',
    segment: { time: 'Time', turn: 'Turns', request: 'Calls' },
    segmentCount: { turn: '{{count}} turns', request: '{{count}} calls' },
    segmentRange: { turn: '{{range}} turns / {{total}} turns', request: '{{range}} calls / {{total}} calls' },
    decode: 'decode',
    clearRange: 'Clear range selection',
    export: 'Export',
    exportJson: 'Export as JSON',
    exportMarkdown: 'Export as Markdown',
    request: 'Request #{{ordinal}}',
    requestCount: '{{count}} requests',
    tokenTotals: 'in {{input}} · out {{output}}',
    notice: {
      loadingTitle: 'Reading the session log',
      loadingDetail: 'Projecting the records this session recorded.',
      absentTitle: 'No Trajectory Yet',
      absentDetail: 'A trajectory appears once this session has run its first turn.',
      emptyTitle: 'Nothing Recorded',
      emptyDetail: 'The session log exists but has produced no records yet.',
      errorTitle: 'Could Not Read the Session Log',
      errorDetail: 'The log is there but could not be projected. The backend reported:',
      retry: 'Try Again',
    },
    kind: {
      system: 'System',
      user: 'User',
      context: 'Context',
      message: 'Model',
      tool: 'Tool',
      compacted: 'Compact',
      approval: 'Approval',
      preset: 'Preset',
    },
    inspector: {
      changes: 'Changes',
      prompt: 'Prompt',
      tools: 'Tools',
      content: 'Content',
      sections: 'Sections',
      source: 'Source',
      text: 'Text',
      thinking: 'Thinking',
      metrics: 'Metrics',
      arguments: 'Arguments',
      result: 'Result',
      schema: 'Schema',
      summary: 'Summary',
      noChanges: 'This snapshot changed nothing.',
      configChanged: 'Configuration',
      toolsChanged: 'Tool Catalog',
      toolsAdded: 'Added',
      toolsRemoved: 'Removed',
      toolsRetitled: 'Changed',
      promptChanged: 'System Prompt',
      noPrompt: 'This request carried no system prompt.',
      noTools: 'This request carried no tools.',
      noContent: 'No content.',
      noSchema: 'This tool was not in the catalog when it was called.',
      stillRunning: 'Still running.',
      truncated: '{{count}} more characters are not shown.',
      producer: 'Producer',
      form: 'Form',
      notice: 'Notice',
      provider: 'Provider',
      model: 'Model',
      ttft: 'Time to First Token',
      duration: 'Duration',
      input: 'Input Tokens',
      output: 'Output Tokens',
      cacheRead: 'Cache Read',
      cacheWrite: 'Cache Write',
      reasoning: 'Reasoning Tokens',
      trigger: 'Trigger',
      preTokens: 'Tokens Before',
      postTokens: 'Tokens After',
      toolName: 'Tool',
      callId: 'Call Id',
      reason: 'Reason',
      outcome: 'Outcome',
      purpose: 'Purpose',
      route: 'Route',
      contextWindow: 'Context Window',
      preset: 'Preset',
      images: 'Images',
      options: 'Options',
      effort: 'Reasoning Effort',
      temperature: 'Temperature',
      maxTokens: 'Max Tokens',
      stop: 'Stop Sequences',
      adapterDefault: '(adapter default)',
      noHeader: 'This call ran before the first prompt snapshot.',
      loadFull: 'Load full content',
      fullUnavailable: 'The full text is no longer retained.',
      imageUnavailable: 'Image unavailable',
      jumpToResult: 'Go to record #{{index}}',
      inspectRequest: 'Inspect request #{{ordinal}}',
    },
  },
  common: {
    cancel: 'Cancel',
    signInAgain: 'Sign In Again',
    confirm: 'Confirm',
    create: 'Create',
    save: 'Save',
    saving: 'Saving...',
    delete: 'Delete',
    close: 'Close',
    loading: 'Loading...',
    systemDefault: 'Default',
    back: 'Back',
    retry: 'Retry',
    refresh: 'Refresh',
    continue: 'Continue',
    next: 'Next',
    terminal: 'Terminal',
    edit: 'Edit',
    add: 'Add',
  },
  bots: {
    row: {
      main: 'Main',
      sandboxStarting: 'Starting its sandbox',
      opening: 'Opening…',
      sandboxProblem: 'Its sandbox cannot start',
      unread: '{{count}} unread',
      openFailed: 'Could not open the bot: {{error}}',
      threadOpenFailed: 'The bot panel is open, but its Home Thread did not start: {{error}}',
      workSessions: 'Work sessions of {{name}}',
    },
    state: {
      idle: 'Idle',
      working: 'Working',
      waiting: 'Waiting for You',
      paused: 'Paused',
      harnessDisabled: 'Harness Disabled',
    },
    actions: {
      menuLabel: 'Bot Actions',
      newBot: 'New Bot',
      newRoom: 'New Bot Group',
      importBot: 'Import Bot',
    },
    create: {
      title: 'New Bot',
      stepProgress: 'Step {{current}} of {{total}}',
      steps: {
        identity: 'Identity',
        runtime: 'Harness & Model',
        computer: 'Computer',
      },
      identityHint: 'Choose a name and avatar for this bot.',
      nameLabel: 'Name',
      namePlaceholder: 'e.g. Code Reviewer',
      nameDuplicate: 'A bot with this name already exists.',
      avatarLabel: 'Avatar',
      runtimeHint: 'Choose the harness, default model, and effort.',
      runtimeField: 'Harness & Model',
      runtimeLoading: 'Loading available harnesses…',
      runtimeEmpty: 'No local harness is ready yet. You can still configure a preset or assign a sandbox or remote computer.',
      computerHint: 'Choose where this bot runs.',
      computerOptions: {
        hostDescription: 'Runs directly on this computer with local workspace access.',
        sandboxDescription: 'Runs in an isolated local container with its own environment.',
        sandboxGuiDescription: 'Runs in an isolated container with a virtual display for GUI apps.',
        remoteSection: 'Remote Computers',
        remoteEmpty: 'No remote computers paired yet.',
      },
      remoteRuntimeIncompatible: '{{harness}} is not available on {{machine}}. Adjust the runtime below before creating.',
      back: 'Back',
      next: 'Next',
      submit: 'Create Bot',
    },
    sidebar: {
      searchPlaceholder: 'Search bots & messages…',
      clearSearch: 'Clear search',
      searchContacts: 'Bots & Bot Groups',
      searchMessages: 'Messages',
      searchEmpty: 'No matching bots or messages.',
      roomsSection: 'Bot Groups',
      switchWorkspace: 'Switch Sessions / Bots',
      workspaceTitle: "{{name}}'s workspace",
    },
    panel: {
      notFound: 'This bot is no longer available.',
      sharedUserNote: 'Shared user profile (USER.md) is managed in Settings → Bots.',
      settings: 'Bot Settings',
      settingsTabTitle: '{{name}} · Settings',
    },
    empty: {
      greeting: 'Introducing itself…',
      hint: 'Send a message to start chatting.',
    },
    home: {
      intro: 'Intro',
      sessionsTitle: 'Sessions',
      sessionsEmpty: 'No active sessions.',
      backToHome: 'Home Thread',
      threadStartFailed: 'The Home Thread did not start',
      resetRouter: 'Reset router',
      resetRouterDone: 'Router reset to default template',
    },
    filesTree: {
      profile: 'Profile & Rules',
      shared: 'Shared',
      memory: 'Memory',
      behaviors: 'Behaviors',
      actions: 'Actions',
      programs: 'Router & Programs',
      skills: 'Skills',
      projects: 'Repositories',
      emptyProfile: 'No SOUL.md yet.',
      emptyMemory: 'No memory notes yet. Chat or run /learn to add some.',
      emptyBehaviors: 'No behaviors yet.',
      emptyActions: 'No actions yet.',
      emptyPrograms: 'No router or program files yet.',
      emptySkills: 'No skills installed yet.',
      showRaw: 'Show raw files',
      showFriendly: 'Show friendly view',
    },
    slash: {
      newDesc: 'Start a fresh Home Thread',
      homeDesc: 'Open Bot Home in the Bot Panel',
      settingsDesc: 'Open Bot Settings in the Bot Panel',
      pauseDesc: 'Pause this bot and its routines',
      resumeDesc: 'Resume this bot and its routines',
      compactDesc: 'Compact the current conversation context',
      learnDesc: 'Start a learning session to capture rules, skills, or memory',
      learnStarted: 'Starting learning session…',
      learnUpdated: 'Learning session updated: {{summary}}',
      learnNoChanges: 'Learning session finished with no changes',
      learnSkipped: 'Learning session skipped: {{reason}}',
      learnFailed: 'Learning session failed: {{error}}',
      skillDesc: 'Bot skill',
      paused: '{{name}} paused',
      pausedStopped_one: '{{name}} paused. {{count}} work session it was running was stopped.',
      pausedStopped_other: '{{name}} paused. {{count}} work sessions it was running were stopped.',
      resumed: '{{name}} resumed',
    },
    chat: {
      thinking: 'Thinking…',
      workingWith: '{{activity}}…',
      activity: {
        thinking: 'Thinking',
        working: 'Working on it',
        draftingReply: 'Drafting a reply',
        compacting: 'Organizing context',
        retrying: 'Rate limited, retrying shortly',
        readingFile: 'Reading {{file}}',
        readingFiles: 'Reading {{file}} and {{count}} files',
        readingCode: 'Reading code',
        editingFile: 'Editing {{file}}',
        editingCode: 'Editing files',
        searchingFor: 'Searching for "{{query}}"',
        searchingCode: 'Searching the codebase',
        runningTests: 'Running tests',
        checkingBuild: 'Checking the build',
        checkingChanges: 'Checking recent changes',
        installingDeps: 'Installing dependencies',
        runningCommand: 'Running a command',
        browsingSite: 'Checking {{site}}',
        browsingWeb: 'Browsing the web',
        searchingWebFor: 'Searching "{{query}}"',
        searchingWeb: 'Searching the web',
        usingApp: 'Working in {{app}}',
        usingComputer: 'Using the desktop',
        usingDevice: 'Working on {{target}}',
        usingDeviceGeneric: 'Using the device',
        delegatingWork: 'Assigning background work',
        checkingProgress: 'Checking task progress',
        usingTool: 'Using {{name}}',
        parallelSummary: 'Working on {{count}} sessions',
        singleSummary: 'Active session',
        expandLabel: 'Show active sessions',
        collapseLabel: 'Hide active sessions',
        openSession: 'Open session {{title}}',
      },
      addReaction: 'Add reaction',
      reactionHint: 'Pick feedback',
      moreEmojis: 'More emojis',
      searchEmojis: 'Search emojis…',
      noEmojis: 'No matching emojis',
      reactedYou: 'You',
      reactionLabels: {
        good: 'Good',
        great: 'Love it',
        perfect: 'Perfect',
        off: 'Slightly off',
        unsatisfied: 'Unsatisfied',
        wrong: 'Wrong',
      },
    },
    forward: {
      select: 'Select',
      selectedCount: '{{count}} selected',
      forward: 'Forward',
      cancel: 'Cancel',
      title: 'Forward messages',
      searchPlaceholder: 'Search bots or Bot Groups…',
      botsSection: 'Bots',
      roomsSection: 'Bot Groups',
      emptyTargets: 'No matching bots or Bot Groups.',
      notePlaceholder: 'Add an optional note…',
      send: 'Send',
      sent: 'Forwarded to {{target}}',
      you: 'You',
    },
    session: {
      maximize: 'Open as full session',
      restoreToBot: 'Restore to Bot view',
    },
  },
  rooms: {
    empty: 'No messages yet. @mention a bot to give it the floor; a message that mentions nobody is only recorded.',
    replying: '{{name}} is replying…',
    waitingForUser: 'The bots have had their turns. The Bot Group waits for you.',
    noMention: 'No bot was mentioned, so none will reply. @mention a bot to give it the floor.',
    needsMembers: 'A Bot Group needs at least {{min}} bots, and this one has fewer. Its messages are kept; add a bot to it to keep talking here.',
    notice: {
      busy: '{{name}} was busy and did not take this turn. @mention it again when it is free.',
      failed: '{{name}} could not reply. @mention it again to retry.',
    },
    loadFailed: 'This Bot Group could not be loaded.',
    formerMember: 'Former member',
    newMessages_one: '{{count}} new message',
    newMessages_other: '{{count}} new messages',
    jumpToLatest: 'Jump to the latest message',
    offline: 'Offline',
    offlineHint: 'Offline: it will not reply until it is back',
    mentionAllHint: 'Every member replies',
    forwardedFrom: 'Forwarded from {{names}}',
    composerPlaceholder: 'Message the Bot Group — a bot replies only when you @mention it',
    send: 'Send',
    stop: 'Stop',
    members: 'Members',
    close: 'Close Bot Group',
    active: 'A bot is replying',
    actions: 'Bot Group Actions',
    edit: 'Edit Bot Group',
    delete: 'Delete Bot Group',
    home: {
      title: 'Group Home',
      notFound: 'Bot Group not found.',
      memberCount_one: '{{count}} member',
      memberCount_other: '{{count}} members',
      manageTitle: 'Bot Group Settings',
    },
  },
  sidebar: {
    rooms: 'Bot Groups',
    bots: 'Bots',
    newSession: 'New Session',
    tabs: {
      sessions: 'Sessions',
      files: 'Files',
    },
    pinned: 'Pinned',
    settled: 'Settled',
    offlineEnvironments: 'Offline',
    drafts: {
      title: 'Drafts',
      untitled: 'Untitled Draft',
      justNow: 'just now',
      minutesAgo: '{{count}}m ago',
      hoursAgo: '{{count}}h ago',
      daysAgo: '{{count}}d ago',
      pendingSync: 'Pending Sync',
      pendingSyncHint: 'Saved on this computer; it will sync when the host reconnects.',
    },
    /** Marks a draft row or a session row whose message goes out at that time. */
    scheduledFor: 'Scheduled for {{time}}',
    projects: 'Projects',
    focusExit: 'Exit Focus',
    focusLevels: 'Focus Levels',
    focusSwitchEnvironment: 'Select Environment',
    focusSwitchSession: 'Select Session',
    focusSwitchFolder: 'Select Folder',
    parentFolder: 'Back to {{name}}',
    newEntry: 'New',
    focusChildrenLoadFailed: 'Could not load child sessions. Retry',
    thisMac: 'This Mac',
    thisPc: 'This PC',
    hostDisconnected: 'Host offline',
    hostConnectHint: 'Use the power button next to the host name to connect.',
    hostConnectFailed: 'Could not connect: {{message}}',
    hostDisconnectFailed: 'Could not disconnect: {{message}}',
    hostUpgrading: 'Upgrading {{label}} from SuperOne CLI {{remoteVersion}} to {{targetVersion}}…',
    hostUpgraded: '{{label}} upgraded to SuperOne CLI {{version}}',
    hostDesktopUpdating: 'Updating SuperOne on {{label}} from {{remoteVersion}} to {{targetVersion}}…',
    hostDesktopUpdated: '{{label}} updated to SuperOne {{version}}',
    hostUpgradeFailed: 'Could not upgrade {{label}}: {{error}}',
    hostOutdatedManual:
      '{{label}} runs SuperOne CLI {{remoteVersion}}, older than this desktop ({{targetVersion}}). It was not paired over SSH, so upgrade it on the host with `npm install -g @super-one/cli@alpha` and restart the node.',
    groupBy: {
      label: 'Group By',
      project: 'By Project',
      environment: 'By Environment',
    },
    hover: {
      worktree: 'Worktree',
      offline: 'Offline',
      needsUpgrade: 'Needs Upgrade',
      upgrading: 'Upgrading',
    },
    environmentSection: {
      empty: 'No projects on this environment.',
      noSessions: 'No sessions',
      loadFailed: 'Could not load projects. Retry',
    },
    sessionOffline: 'Environment Offline',
    botSource: 'Created by {{name}}',
    actionTarget: '{{environment}} · {{path}}',
    addProject: {
      title: 'Add Project',
      description: 'on {{host}}',
      stepTitle: {
        source: 'Add Project',
        browse: 'Open or Create a Folder',
        github: 'Search GitHub',
        url: 'Enter a Git URL',
        destination: 'Choose Clone Location',
      },
      sources: {
        title: 'Sources',
        searchPlaceholder: 'Type a path, or pick a source...',
        local: { label: 'Local Folder', hint: 'Open or create a folder on this machine.' },
        github: {
          label: 'GitHub Repository',
          hint: 'Search by name, owner/repo, or paste a GitHub URL.',
        },
        url: { label: 'Git URL', hint: 'Clone from any git remote.' },
      },
      pathPlaceholderLocal: '~/Projects/',
      pathPlaceholderRemote: '/home/superone/',
      repoPlaceholderGithub: 'Name, owner/repo, or GitHub URL',
      repoPlaceholderUrl: 'https://github.com/owner/repo.git',
      destinationPlaceholder: 'Where should it be cloned?',
      repository: 'Repository',
      repoInvalidGithub: 'Type owner/ to search, or paste a GitHub URL.',
      repoInvalidUrl: 'Enter an https, ssh or git clone URL.',
      githubRepos: 'Repositories',
      githubYourRepos: 'Your Repositories',
      githubSearchResults: 'Search Results',
      githubSearching: 'Searching',
      githubNoRepos: 'No Repositories Matched.',
      githubNeedCli:
        'Install and sign in to GitHub CLI (gh) to list your repos, or type owner/repo.',
      githubPrivate: 'Private',
      clonesInto: 'Clones into {{path}}',
      cloningInto: 'Cloning into {{path}}',
      cloning: 'Cloning...',
      runInBackground: 'Run in Background',
      cloneCompleted: 'Cloned {{name}}',
      cloneFailed: 'Failed to clone {{name}}: {{error}}',
      willCreateDirectory: 'Will create {{path}}',
      createSection: 'Create',
      createDirectory: 'Create Directory',
      saveAsDefaultClonePath: 'Save as Default Clone Path',
      shallowClone: 'Shallow Clone (--depth=1)',
      pathRequired: 'Enter a project path.',
      destinationExists:
        '"{{path}}" already exists with a different repository. Choose another directory to clone into.',
      destinationProjectExists: 'Project already exists.',
      destinationSameRepoExists: 'Repository already exists.',
      destinationConflict: 'Clone name conflict: a different folder already exists here.',
      browse: 'Browse',
      browseWith: 'Browse with',
      browseWithFinder: 'Browse with Finder',
      browseWithExplorer: 'Browse with File Explorer',
      directories: 'Directories',
      noDirectories: 'No directories here.',
      actions: {
        // Lowercase: also used as the footer ↵ shortcut label.
        select: 'select',
        continue: 'continue',
        add: 'add',
        clone: 'clone',
        open: 'open',
        create: 'create',
      },
      hintTab: 'autocomplete',
      hintNav: 'navigate',
      hintBack: 'back',
      hintCancel: 'cancel',
      clear: 'Clear input',
    },
    sort: {
      title: 'Sort Projects',
      recent: 'Recent Activity',
      added: 'Date Added',
    },
    empty: 'No projects yet',
    noFiles: 'No files',
    filesUnavailable: 'This machine does not share its files',
    refreshFiles: 'Refresh file tree',
    showChangedFiles: 'Only Changed Files',
    noChangedFiles: 'No changes in this folder',
    createFailed: 'Could not create {{name}}: {{error}}',
    dropFailed: 'Could not move or copy: {{error}}',
    downloading: 'Downloading {{name}}…',
    downloaded: 'Saved {{name}} to Downloads',
    downloadFailed: 'Could not download {{name}}: {{error}}',
    search: {
      placeholder: 'Search files...',
      noResults: 'No matching files',
    },
    settings: 'Settings',
    remote: {
      connected: 'Connected',
      disconnected: 'Disconnected',
      deviceConnectedToast: '{{name}} connected',
      lanActive: 'Active',
      lanInactive: 'Inactive',
      upload: {
        receiving: 'Receiving file',
        completed: 'File received',
        failed: 'Transfer failed',
        route: '{{device}} → {{dir}}',
      },
    },
    deleteSession: {
      title: 'Delete Session?',
      descriptionPrefix: 'will be removed from SuperOne. You can still access it via',
      descriptionSuffix: ':',
      appDescription: 'will be removed from SuperOne. {{appName}} sessions do not have a CLI resume command.',
      dontAsk: "Don't ask again",
      delete: 'Delete',
      deleting: 'Deleting…',
    },
    removeProject: {
      title: 'Remove Project?',
      description: 'and all its chat sessions will be removed from SuperOne. Your project files will not be affected.',
      descriptionKeepHistory: 'will be removed from the project list. Its chat history will be kept and restored if you reopen this folder.',
      deleteDataLabel: 'Also permanently delete all chat sessions and history',
      remove: 'Remove',
    },
    renameSession: {
      title: 'Rename Session',
    },
    pending: {
      allowTool: 'Allow {{tool}}?',
      allowApp: 'Allow {{app}}?',
      allowComputerUse: 'Allow computer use?',
      approveVideoGen: 'Approve video generation?',
      confirmNamed: 'Confirm {{name}}?',
      confirmSettings: 'Confirm {{count}} settings?',
      confirmConfig: 'Confirm config change?',
      waitingInput: 'Waiting for input',
      reviewPlan: 'Review plan',
      collabFallback: 'Approve agent launch?',
      collabOne: 'Launch {{name}}?',
      collabOneWithRole: 'Launch {{name}} · {{role}}?',
      collabTwo: 'Launch {{a}} + {{b}}?',
      collabMany: 'Launch {{count}} agents?',
      agentLaunch: 'agent launch',
      toolFallback: 'tool',
    },
    editProject: {
      title: 'Edit Project',
      nameLabel: 'Project Name',
      foldersLabel: 'Workspace Folders',
      addFolder: 'Add Folder',
      addFolderRemote: 'Type a path on the host…',
      emptyFolders: 'No workspace folders yet',
      removeFolder: 'Remove Folder',
      primaryBadge: 'Primary',
      restartNotice:
        'Removing a folder restarts any running Claude session on the next message. Codex and other harnesses pick it up on their next turn.',
    },
    projectHover: {
      sessions_one: '{{count}} Session',
      sessions_other: '{{count}} Sessions',
      terminalsHint: 'Open in the project terminal panel and shared by its sessions.',
    },
    environmentHover: {
      kindLocal: 'This Computer',
      kindDesktop: 'Remote Desktop',
      kindNode: 'Node',
      sharedBy: 'Shared by {{name}}',
      projects_one: '{{count}} Project',
      projects_other: '{{count}} Projects',
      memoryFree: '{{amount}} Free',
      cpu: '{{name}} · {{percent}}%',
      cpuPercent: '{{percent}}%',
      cpuCores_one: '{{count}} core',
      cpuCores_other: '{{count}} cores',
    },
    environmentSettings: {
      title: 'Environment Settings',
      name: 'Display Name',
    },
    contextMenu: {
      editProject: 'Edit Project',
      removeProject: 'Remove Project',
      automations: 'Automations',
      miniApps: 'Background apps',
      hostUptimeS: '{{s}}s',
      hostUptimeMS: '{{m}}m {{s}}s',
      hostUptimeHM: '{{h}}h {{m}}m',
      openMiniApp: 'Open',
      stopHost: 'Stop',
      runNow: 'Run Now',
      edit: 'Edit',
      delete: 'Delete',
      noSessions: 'No sessions',
      showMore: 'Show More',
      showLess: 'Show Less',
      expandChildren: 'Expand sub-sessions',
      collapseChildren: 'Collapse sub-sessions',
      searchSessions: 'Search sessions…',
      rename: 'Rename Session',
      renameFile: 'Rename',
      newFile: 'New File',
      newFolder: 'New Folder',
      pin: 'Pin Session',
      unpin: 'Unpin Session',
      hide: 'Hide Session',
      unhide: 'Unhide Session',
      settle: 'Settle',
      unsettle: 'Unsettle',
      settling: 'Settling…',
      unsettling: 'Unsettling…',
      settleBlocked: 'Cannot settle while a child session is still running',
      settleAllIdleSessions: 'Settle All Idle Sessions',
      markAsRead: 'Mark as Read',
      markAsUnread: 'Mark as Unread',
      tags: 'Tags',
      noTags: 'No tags',
      tagCopiedToast: 'Tag copied',
      copySessionId: 'Copy Session ID',
      copyWorkingDirectory: 'Copy Working Directory',
      openFolder: 'Open Folder',
      download: 'Download',
      openInMiniWindow: 'Open in Mini Window',
      floatChat: 'Float Chat',
      dockChat: 'Dock Chat',
      dragToFloatChat: 'Drag here to float chat',
      releaseToFloatChat: 'Release to float chat',
      convertToMiniWindow: 'Convert to Mini Window',
      dragToMiniWindow: 'Release to open as mini window',
      forkToWorktree: 'Fork to New Worktree',
      newSideChat: 'New Side Chat',
      forkToLocal: 'Fork to Same Worktree',
      forkToSameWorktree: 'Fork to Same Worktree',
      mentionInNewSession: 'Mention in New Session',
      handbackToBot: 'Handback to {{name}}',
      handbackToBotFailed: 'Could not hand back to {{name}}: {{message}}',
      handedBackToBotToast: 'Handed back to {{name}}',
      forkingToast: 'Forking session…',
      forkedToast: 'Forked to a new worktree',
      forkedLocalToast: 'Forked in the same worktree',
      sessionIdCopiedToast: 'Session ID Copied',
      sessionIdNotReadyToast: 'Session ID not ready — copied internal id',
      workingDirCopiedToast: 'Working Directory Copied',
      addToChat: 'Add to Chat',
      copyPath: 'Copy Path',
      copyRelativePath: 'Copy Relative Path',
      previewInBrowser: 'Preview in Browser',
    },
    appDrawer: {
      miniAppsSection: 'Mini Apps',
      buildYourOwn: 'Build Your Own',
      marketplace: 'Marketplace',
      buildAppPrompt: 'Help me build a mini app for SuperOne. First call `read_manual({ domain: "miniapp", topic: "overview" })` (via the `superone` MCP server) to load the development guide, then guide me through the process step by step.',
    },
  },
  shell: {
    startup: {
      title: 'Super One',
      tagline: 'The one, the only!',
      openProject: 'Open Project',
    },
    onboarding: {
      notifications: {
        label: 'Notifications',
        description: 'Get told when an agent needs you and you are looking elsewhere.',
        allowHint: 'macOS will ask for permission — choose Allow.',
      },
      welcome: {
        title: 'Welcome to Super One',
        tagline: 'The desktop home for your coding agents.',
        themeLabel: 'Appearance',
      },
      discover: {
        title: 'Enable Harnesses You Like',
        subtitle:
          'We scanned your machine for supported CLIs. SuperOne still installs its own managed runtimes for Claude and Codex so versions stay consistent.',
        scanning: 'Scanning for installed CLIs…',
        rescan: 'Scan again',
        detected: 'Detected on this computer',
        notFound: 'Not found',
        willDownload: 'Will download SuperOne runtime',
        useManaged: 'Uses SuperOne managed runtime',
        enableSelected: 'Enable selected ({{count}})',
        skip: 'Skip for now',
        enabling: 'Enabling…',
        enableFailed: 'Could not enable {{id}}: {{message}}',
        ids: {
          claude: 'Claude Code',
          codex: 'Codex',
          opencode: 'OpenCode',
          cursor: 'Cursor',
          'acp-grok': 'Grok',
          'acp-antigravity': 'Antigravity',
        },
      },
    },
    harnessAlign: {
      title: 'Align Harness Version',
      subtitle: 'Installing SuperOne-managed runtimes for your enabled harnesses…',
      checking: 'Checking installed versions…',
      failed: 'Could not align harness runtimes.',
    },
    setup: {
      required: {
        title: 'Setup Required',
        description: 'Claude Code is required to power this app. Install it to continue.',
      },
      installing: {
        title: 'Installing Claude Code...',
        description: "This may take a minute or two. Please don't close the app.",
      },
      success: {
        title: 'Installation Complete',
        description: 'Claude Code is ready to use.',
      },
      error: {
        title: 'Installation Failed',
        description: 'Something went wrong. Check the output below and try again.',
      },
      install: 'Install Claude Code',
    },
    update: {
      checking: 'Checking for updates...',
      available: 'Update',
      availableHint: 'Update {{version}} available — click to download',
      preparing: 'Preparing update {{version}}...',
      preparingShort: 'Preparing',
      upToDate: "You're up to date",
      downloading: 'Downloading {{version}}...',
      downloadingWithProgress: 'Downloading {{version}}... {{progress}}%',
      downloadingHarnessWithProgress:
        'Preparing harnesses for {{version}}... {{progress}}% ({{harness}})',
      harnessFailed: 'Could not download harness runtimes for this update.',
      harnessError: 'Harness prep failed for {{version}}. Click to retry.\n{{message}}',
      retryHarness: 'Retry',
      ready: 'v{{version}} is ready',
      restart: 'Restart',
      migration: {
        pill: 'Reinstall',
        pillDownloading: 'Downloading new version… {{progress}}%',
        pillDownloaded: 'Open installer',
        pillError: 'Download failed — click to retry',
        title: 'SuperOne needs a one-time reinstall',
        body: 'To support system features such as Touch ID passkeys, SuperOne has changed its application identity. This step cannot happen automatically: download the new version once and replace the current app with it.',
        keeps: 'Your sessions, projects, settings and sign-ins are kept.',
        download: 'Download New Version',
        downloadVersion: 'Download {{version}}',
        downloading: 'Downloading {{version}}… {{progress}}%',
        downloadedWhere: 'Saved to your Downloads folder as {{file}}.',
        downloadedSteps: 'The button below opens the installer and quits SuperOne. Drag SuperOne into Applications, choose Replace when asked, then open SuperOne again.',
        openAndQuit: 'Open Installer and Quit',
        reveal: 'Show in Finder',
        later: 'Later',
        retry: 'Retry',
        error: 'Download failed: {{message}}',
      },
    },
    mosaic: {
      noSpace: 'Not enough space',
    },
    terminal: {
      heldBy: {
        host: '{{host}} is using this terminal.',
        hostUnnamed: 'Its computer is using this terminal.',
        phone: 'A phone is using this terminal.',
        desktop: 'Another computer is using this terminal.',
      },
      viewOnly: 'View Only',
      takeOver: 'Take Over',
      disconnect: 'Disconnect',
    },
  },
  identityHandoff: {
    title: 'SuperOne has a new application identity',
    body: 'macOS will now ask whether SuperOne may use the keychain item that holds your saved keys. Choose "Always Allow" — otherwise your saved API keys and sign-ins will need to be entered again.',
    continue: 'Continue',
  },
  notifications: {
    prime: {
      title: 'Notifications are on',
      body: "SuperOne will let you know when an agent needs you and you're looking elsewhere.",
    },
    push: {
      body: 'Needs you. Open SuperOne to read the message.',
      test: 'A test from SuperOne. This channel works.',
    },
    untitledSession: 'Untitled session',
    waitingApproval: 'Waiting for approval',
    waitingInput: 'Waiting for your input',
    completed: 'Finished',
    stalled: 'Stalled with no recent progress',
  },
  settings: {
    bots: {
      title: 'Bots',
      subtitle: 'Shared settings that apply to every bot.',
      askMain: 'Ask {{name}}',
      empty: 'No bots yet.',
      list: 'Bots',
      mainBadge: 'Main Bot',
      openHome: 'Open Home Thread',
      pause: 'Pause',
      resume: 'Resume',
      definition: 'Definition',
      systemTwoTitle: 'System Two',
      systemOneTitle: 'System One',
      workspaceTitle: 'Environment & Projects',
      addRuntime: 'Add runtime',
      removeRuntime: 'Remove runtime',
      defaultRuntime: 'Default',
      setDefault: 'Set as default',
      addDecisionModel: 'Add decision model',
      addProject: 'Add',
      browseFolder: 'Browse folder…',
      noOpenProjects: 'No other open projects.',
      fields: {
        name: 'Name',
        emoji: 'Emoji',
        avatar: 'Avatar',
        description: 'Description',
        harness: 'Harness',
        model: 'Model',
        decisionModel: 'System One Model',
        decisionModelOff: 'Off',
        decisionModelEmpty: 'No System One models enabled in Providers.',
        decisionModelUnavailable: 'Unavailable ({{model}})',
        permissionMode: 'Permission Mode',
        computer: 'Computer',
        projects: 'Projects',
        home: 'Home Folder',
        checkouts: 'Checkouts',
      },
      allProjects: 'All projects on this machine',
      avatarPresets: {
        visor: 'Visor',
        antenna: 'Antenna',
        cube: 'Cube',
        orb: 'Orb',
        spark: 'Spark',
        catbot: 'Catbot',
      },
      noCheckouts: 'None yet',
      userDefault: 'User default',
      harnessDefault: 'Harness default',
      sandbox: {
        title: 'Sandbox',
        description: 'This bot runs in a sandbox of its own: its home folder is mounted, the user\'s files and credentials are not. It starts when the bot is opened and stops after 30 minutes with nothing to do.',
        state: {
          'backend-missing': 'No Backend',
          stopped: 'Stopped',
          starting: 'Starting',
          running: 'Running',
          error: 'Error',
        },
        backend: 'Backend',
        port: 'Port',
        start: 'Start',
        stop: 'Stop',
        openDisplay: 'Open Display',
        backendMissing: 'Install Docker Sandboxes (sbx), Docker or Podman to run sandbox bots.',
        signInHint: 'Sign in inside the sandbox: open a terminal on "{{name}} (sandbox)" under Remote Control, sign in to the bot\'s harness and run superone harness enable {{harness}}. The first start builds the image and can take a few minutes.',
      },
      files: {
        soul: 'Soul (SOUL.md)',
        user: 'About You (USER.md, shared)',
        machine: 'This Machine (MACHINE.md, shared)',
        notes: 'Notes',
        empty: 'No notes yet. The bot writes them as it learns.',
        deprecated: 'Deprecated',
        noFrontmatter: 'No frontmatter',
        noDescription: 'No description',
        saved: 'Saved',
        discard: 'Discard unsaved changes?',
        placeholder: 'Empty file',
        userHint: 'Every bot reads this file on every turn. Keep it to short directives.',
        machineHint: 'Every bot on this computer reads this file on every turn. Put machine-specific tools, paths, and quirks here.',
        copyToMachine: 'Copy to This Machine',
        copyToMachineHint: 'Every session on this machine reads it as global experience; a machine note of the same topic is replaced.',
        copiedToMachine: 'Copied to this machine\'s experience memory.',
      },
      filesTitle: 'Files',
      filesDescription: 'Plain Markdown in the bot\'s home. The bot edits them too.',
      routines: {
        title: 'Routines',
        description: 'What the bot does on its own. It creates and changes them from its Home Thread.',
        empty: 'No routines yet. Ask the bot for one in its Home Thread.',
        home: 'Home Thread',
        isolated: 'Background',
        failures: '{{count}} failed in a row',
        status: {
          completed: 'Last run done',
          error: 'Last run failed',
          running: 'Running',
          skipped: 'Last run skipped',
          idle: 'Not run yet',
        },
      },
      tools: {
        title: 'Tools',
        description: 'MCP servers, skills and mini-apps the bot set up in its home. They are reloaded when its turn ends.',
        empty: 'None yet. Ask the bot to add an MCP server or a skill to its home.',
        homeOnly: 'This harness reads them only in the Home Thread and routines, not in work sessions.',
        unsupported: 'This harness keeps MCP servers per user, so the bot cannot have servers of its own.',
        disabled: 'Off',
        skill: 'Skill',
        app: 'Mini-app',
        cli: 'CLI Tool',
        reload: 'Reload',
        reloading: 'Reloading…',
        enable: 'Enable {{name}}',
        disable: 'Disable {{name}}',
        remove: 'Uninstall {{name}}',
        secrets: 'Saved Secrets',
        deleteSecret: 'Remove {{name}}',
        confirmAction: 'Confirm {{name}}',
        cancelAction: 'Cancel',
        retry: 'Retry',
        missingSecrets: 'Missing secrets: {{names}}',
        toolsCount: '{{count}} tools',
        status: {
          connected: 'Connected',
          failed: 'Failed',
          needsAuth: 'Needs Auth',
          pending: 'Connecting',
          disabled: 'Off',
          missingSecret: 'Missing Secret',
        },
      },
      rooms: {
        title: 'Bot Groups',
        description: 'Group chats between you and several bots. Each bot answers in a seat of its own, apart from its Home Thread.',
        empty: 'No Bot Groups yet.',
        create: 'New Bot Group',
        createTitle: 'New Bot Group',
        editTitle: 'Edit Bot Group',
        open: 'Open',
        hint: 'Pick {{min}} to {{max}} bots. A bot replies only when a message @mentions it.',
        tooFewBots: 'A Bot Group needs at least {{min}} bots. Create another bot first.',
        name: 'Name',
        members: 'Bots',
        turnLimit: 'Bot Turn Limit',
        turnLimitHint: 'Bot replies allowed between two of your messages, up to {{max}}. Leave empty for no limit.',
        deleteTitle: 'Delete {{name}}?',
        deleteHint: 'Its log and the bots\' seats in it are removed. The bots stay.',
      },
      import: {
        open: 'Import',
        title: 'Import Bot',
        hint: 'This bot comes from its folder. Check where it runs and what it installs; untick an MCP server or a skill to leave it out. Nothing that is not listed here is installed.',
        invalid: 'This archive cannot be imported: {{error}}',
        unpaired: 'This machine is not paired with this desktop. The bot cannot start until it is paired, or until the bot is moved.',
        sandboxNew: 'It gets a new sandbox of its own.',
        soul: 'Soul',
        soulCut: 'Only the beginning is shown.',
        servers: 'MCP servers (they run on the bot\'s computer)',
        serverGiven: 'Given: {{names}}',
        skills: 'Skills',
        apps: 'Mini-apps',
        memory: 'Memory',
        programs: 'Behaviors and Actions',
        programsNotice: 'Imported programs stay in draft until you verify and deploy them. Live scripts run with Node.js privileges on the selected computer.',
        includePrograms_one: 'Import {{count}} Program File as a Draft',
        includePrograms_other: 'Import {{count}} Program Files as Drafts',
        memoryFiles_one: '{{count}} file',
        memoryFiles_other: '{{count}} files',
        rest: 'Other files',
        restHint_one: 'The folder holds {{count}} more file. It is not copied. Such files can be harness settings and hooks, which run commands in the bot\'s sessions.',
        restHint_other: 'The folder holds {{count}} more files. They are not copied. Such files can be harness settings and hooks, which run commands in the bot\'s sessions.',
        restCopy_one: 'Also copy this file',
        restCopy_other: 'Also copy these {{count}} files',
        restMore_one: 'and {{count}} more',
        restMore_other: 'and {{count}} more',
        repositories: 'Projects on this machine',
        confirm: 'Import',
        done: '{{name}} imported',
      },
      export: 'Export',
      exported: 'Saved to {{file}}',
      access: {
        title: 'Access to Your Things',
        description: 'What of yours this bot may reach. It starts with none of it. Only you change this, here, and an export never carries it.',
        loading: 'Loading…',
        loadFailed: 'Could not load what this bot may reach.',
        retry: 'Retry',
        browserProfile: 'Browser Profile',
        browserProfileHint: 'The profile its sessions browse in. Its own holds none of your sign-ins; one of yours gives it every sign-in in that profile.',
        browserProfileAway: 'This bot does not run on this machine, and it now browses with your sign-ins in this profile.',
        ownProfile: 'Its own (default)',
        yourProfile: 'Yours: {{name}}',
        userChrome: 'My Chrome',
        userChromeHint: 'Let it drive your own Chrome through the extension, with everything you are signed in to there.',
        userChromeUnavailable: 'Only a bot that runs on this machine can use your Chrome.',
        sessionRecords: 'My Session Records',
        sessionRecordsHint: 'Let it list, search and read the sessions on your other machines, this one included. Without this it reads only the sessions on its own computer.',
        mediaGeneration: 'Speech and Image Generation',
        mediaGenerationHint: 'Let it use this desktop\'s speech and image tools. Your providers bill you for what it generates.',
        computerApps: 'Apps on This Computer',
        computerAppsHint: 'Apps it may operate without asking. It asks in its chat first; answering "Always allow" there adds the app here. The apps you always allow for your own chats are not its.',
        computerAppsUnavailable: 'Only a bot that runs on this machine can operate apps on it.',
        computerAppsEmpty: 'None yet.',
        devices: 'Devices',
        devicesHint: 'Simulators, emulators and phones it may take without asking. For any other it asks in its chat.',
        devicesHintAway: 'This bot does not run on this machine, so it cannot ask in a chat here: it uses only the devices you add.',
        devicesEmpty: 'None yet.',
        addDevice: 'Add Device',
        addDeviceLoading: 'Looking for devices on this machine…',
        addDeviceNone: 'No other device is available on this machine right now.',
        addDeviceDone: 'Done',
        remove: 'Remove {{name}}',
      },
      behaviors: {
        tabTitle: 'Behaviors',
        title: 'Behaviors & Actions',
        summary: '{{behaviors}} Behaviors · {{actions}} Actions · {{skills}} Skills',
        summaryBehaviors: '{{count}} Behaviors',
        summaryActions: '{{count}} Actions',
        summarySkills: '{{count}} Skills',
        actionsTabTitle: 'Actions',
        agentFallthrough: 'Agent',
        idleTerminal: 'Done',
        nodeInspector: 'Behavior inspector',
        subscribedEvents: 'Subscribed events',
        modeLabel: 'Execution mode',
        orderLabel: 'Order',
        moveEarlier: 'Earlier',
        moveLater: 'Later',
        openFile: 'Open file',
        noCodeAvailable: 'No source code available for this handler.',
        empty: 'No behaviors configured.',
        runtimeErrorTitle: 'Behavior runtime error',
        viewLogs: 'View logs',
        rollback: 'Roll back',
        runBehaviorTests: 'Test behaviors',
        runActionTests: 'Test actions',
        testsPassed: 'Passed {{count}} test file(s)',
        testsFailed: 'Behavior tests failed',
        dryRun: 'Dry run',
        dryRunResult: 'Dry-run trace',
        noTrace: 'No side effects recorded.',
        enabled: 'enabled',
        testFile: 'Test file',
        recentRuns: 'Recent runs',
        noEventBehaviors: 'No behaviors subscribed to this event.',
        searchEvents: 'Search events…',
        noMatchingEvents: 'No matching events.',
        filter: 'Filter',
        filterByEvent: 'Event',
        filterByBehavior: 'Behavior',
        filterAll: 'All',
        searchBehaviors: 'Search behaviors…',
        noMatchingBehaviors: 'No matching behaviors.',
        noBehaviorsForFilter: 'No behaviors match the current filter.',
        actionsDraftNotice: 'Changes here are drafts. Publish them with the pipeline in Behaviors.',
        actionsTitle: 'Actions',
        noActions: 'No reusable actions yet.',
        searchActions: 'Search actions…',
        noMatchingActions: 'No matching actions.',
        selectAction: 'Select an action to inspect its description and code.',
        actionNoDescription: 'No description.',
        logsTitle: 'Run logs',
        clearLogs: 'Clear',
        noLogs: 'No runs recorded yet.',
        historyTitle: 'Versions',
        modeDefault: 'Default Version',
        modeCustom: 'Custom',
        deployedBadge: 'Deployed',
        uncommittedBadge: 'Uncommitted',
        committedBadge: 'Committed',
        builtInBadge: 'Built-In',
        draftBadge: 'Draft',
        commit: 'Commit',
        committedToast: 'Committed behavior changes',
        commitFailed: 'Commit failed',
        deploy: 'Deploy',
        deployedToast: 'Deployed behaviors',
        deployFailed: 'Deploy failed',
        rebase: 'Rebase',
        rebaseStarted: 'Started rebase session in bot workspace',
        rebaseUnavailable: 'Rebase session is not available',
        activeRelease: 'Active: {{label}}',
        sourceBuiltin: 'Built-In',
        sourceLocal: 'Local',
        sourceFork: 'Fork',
        pinnedBadge: 'Pinned',
        forkedFrom: 'Forked from {{id}}@{{version}}',
        updateBlockedTitle: 'Automatic Update Blocked',
        updateFailedTitle: 'Automatic Update Failed',
        updateDiagnosticDetails: 'Details',
        userConstraintLabel: 'User Constraint',
        userConstraintDisabled: 'Disabled by user on {{event}}',
        userConstraintEnabled: 'Enabled by user on {{event}}',
        userConstraintVersion: 'Pinned by user to {{selector}}',
        baseLabel: 'Base',
        policyLabel: 'Policy',
        declarationLabel: 'Declaration',
        effectivePipelineLabel: 'Effective Pipeline',
        readOnlyPreview: 'Read-Only Snapshot',
        origins: {
          initial: 'Initial',
          user: 'User',
          agent: 'Agent',
          auto_update: 'Auto-Update',
          rollback: 'Rollback',
          restore_default: 'Default',
          migration: 'Migration',
        },
        events: {
          bot_created: 'Bot created',
          bot_updated: 'Bot updated',
          bot_paused: 'Bot paused',
          bot_resumed: 'Bot resumed',
          bot_archived: 'Bot archived',
          bot_restored: 'Bot restored',
          session_created: 'Session created',
          session_resumed: 'Session resumed',
          session_control_changed: 'Session control changed',
          turn_started: 'Turn started',
          turn_finished: 'Turn finished',
          task_finished: 'Task Finished',
          session_settled: 'Session settled',
          message_received: 'Message received',
          message_routed: 'Message routed',
          message_posted: 'Message posted',
        },
        eventDoc: {
          triggerLabel: 'Trigger',
          payloadLabel: 'Payload',
          fallthroughLabel: 'Default fallthrough',
          subscribedLabel: 'Subscribed behaviors',
          subscribedValue: '{{count}} total ({{enabled}} enabled)',
          triggers: {
            bot_created: 'Emitted once when the Bot and its Home are ready for first use.',
            bot_updated: 'Emitted when a change to the Bot definition commits, excluding secrets.',
            bot_paused: 'Recorded when the host commits a transition into pause; delivered after resume.',
            bot_resumed: 'Emitted when the host lifts a pause, after buffered pause observations.',
            bot_archived: 'Recorded when the Bot leaves active service through recoverable deletion; delivered after restore.',
            bot_restored: 'Emitted when an archived Bot becomes available again, after buffered archive observations.',
            session_created: 'Emitted when a new Home or Work session receives durable identity and ownership.',
            session_resumed: 'Emitted when a previously unloaded session successfully resumes for execution.',
            session_control_changed: 'Emitted when a Work session changes controller or supervising parent.',
            turn_started: 'Emitted when a session begins executing an admitted turn.',
            turn_finished: 'Emitted once per started turn when it reaches a terminal outcome.',
            task_finished: 'Emitted after a dispatched task completes, fails or is cancelled. Read the result with ctx.tasks.inspect(event.taskId).',
            session_settled: 'Emitted when a session completes its lifecycle or retires through explicit replacement.',
            message_received: 'Emitted on the dispatch path when Home accepts a new incoming request.',
            message_routed: 'Emitted when a session accepts initial assignment or takes ownership through handoff.',
            message_posted: 'Emitted when a Behavior or Home agent commits a distinct Bot post to Home.',
          },
          fallthroughs: {
            dispatch: 'Use ctx.sessions.send for one session, ctx.sessions.dispatch for multiple tasks, or ctx.home.post to reply directly.',
            async: 'An event without a subscriber runs no behavior.',
          },
        },
      },
      moreActions: 'More actions',
      advancedTitle: 'Advanced',
      advancedDescription: 'Workspace directories and repository checkouts.',
      runtimesTitle: 'Available Runtimes',
      runtimesDescription: 'Configured harnesses, models, and host availability for this bot.',
      runtimes: {
        loading: 'Loading model runtimes…',
        empty: 'Using the bot\'s single default model configuration.',
        defaultBadge: 'Default',
        host: 'Host',
        activeSessions: 'Active sessions',
        modalities: 'Modalities',
        status: {
          ready: 'Ready',
          disabled: 'Disabled',
          unauthenticated: 'Sign-in required',
          over_budget: 'Over budget',
          unavailable: 'Unavailable on host',
        },
      },
      evolution: {
        loading: 'Loading evolution history…',
        empty: 'No evolution revisions yet.',
        recoveryTitle: 'Program recovery available',
        restoreLastWorking: 'Restore last working',
        runNow: 'Evolve now',
        resetShort: 'Reset',
        statusHealthy: 'Healthy',
        statusUnhealthy: 'Needs attention',
        revisionsCount: '{{count}} versions',
        pendingSignals: '{{count}} pending',
        evidenceCount: '{{count}} evidence',
        lastReview: 'Last {{time}}',
        disable: 'Disable',
        restore: 'Restore',
        source: 'Source',
        scope: 'Scope',
        evidence: 'Evidence',
        revisionId: 'Revision ID',
        sourceTask: 'Source task',
        noOutcomes: 'No later task outcomes recorded yet.',
        recentUpdates: 'Recent updates',
        showAll: 'Show all ({{count}})',
        showLess: 'Show less',
        sources: {
          starter: 'Starter',
          user: 'Manual',
          import: 'Import',
          learning: 'Learning',
          restore: 'Restore',
        },
        statuses: {
          active: 'Active',
          superseded: 'Previous',
          disabled: 'Disabled',
          restored: 'Restored',
          failed: 'Failed',
        },
      },
      changeHint: 'To change how a bot runs, its projects or its computer, ask {{name}}: every such change goes through a confirmation card.',
      editTitle: 'Edit Bot',
      editHint: 'Name, emoji and description. The bot edits its own soul and notes.',
      harnessDisabledHint: '{{harness}} is switched off on this computer, so this bot is disabled: it starts no routine, group turn or review. Enable {{harness}} in Settings → Harnesses, or switch the bot to another harness below.',
      deleteTitle: 'Delete {{name}}?',
      deleteData: {
        keep_one: 'It leaves the bot list and its routines are deleted. Its home folder (soul, memory, tools) is archived, so you can restore it from Settings → Bots → Deleted Bots.',
        keep_other: 'They leave the bot list and their routines are deleted. Their home folders (soul, memory, tools) are archived, so you can restore them from Settings → Bots → Deleted Bots.',
        purge_one: 'It leaves the bot list and its routines are deleted. Its home folder and the conversations that ran in it are permanently deleted. It cannot be restored.',
        purge_other: 'They leave the bot list and their routines are deleted. Their home folders and the conversations that ran in them are permanently deleted. They cannot be restored.',
        label_one: 'Delete permanently: remove its home folder, with no way to restore it',
        label_other: 'Delete permanently: remove their home folders, with no way to restore them',
        elsewhere: 'A sandbox is removed either way, and the bot is not deleted if that fails. Files on a paired machine stay on that machine.',
        rooms_one: 'The Bot Group {{names}} would be left with one bot, so it is deleted too, with its messages.',
        rooms_other: 'These Bot Groups would be left with one bot each, so they are deleted too, with their messages: {{names}}.',
      },
      sharedProfileTitle: 'About You (USER.md)',
      sharedProfileDescription: 'Shared by every bot on every turn. Keep it to short directives and preferences.',
      machineProfileTitle: 'This Machine (MACHINE.md)',
      machineProfileDescription: 'Shared by every bot running on this computer. Keep machine-specific harnesses, local tools, paths, and quirks here.',
      notificationsTitle: 'Notifications',
      notificationsDescription: 'Configure how bots reach you through desktop alerts, phone pushes, webhooks, SMS or calls.',
      notificationsAction: 'Notification Settings',
      perBotHint: 'Individual bot tasks, routines, work sessions, settings, SOUL, memory, tools and sandboxes are managed in each bot\'s Bot Panel.',
      deleted: {
        title: 'Deleted Bots',
        description: 'A deleted bot keeps its home folder: soul, memory and tools. Restore it, or delete that data for good.',
        deletedOn: 'Deleted {{date}}',
        homeMissing: 'Its home folder is gone, so it cannot be restored.',
        restore: 'Restore',
        restored: '{{name}} is back in your bots.',
        purge: 'Delete Permanently',
        purgeTitle: 'Permanently delete {{name}}?',
        purgeDescription: 'Its home folder (soul, memory, tools and checkouts) and the conversations that ran in it are deleted. This cannot be undone.',
        purgeElsewhere: 'Its memory and sessions on its paired machine stay on that machine.',
        purged: '{{name}} was permanently deleted.',
        loadFailed: 'Deleted bots could not be loaded.',
      },
    },
    layout: {
      tabs: {
        general: 'General',
        appearance: 'Appearance',
        browser: 'Browser',
        computerUse: 'Computer Use',
        terminal: 'Terminal',
        editor: 'Editor',
        apps: 'Mini Apps',
        remote: 'Remote Control',
        usage: 'Usage Stats',
        storage: 'Storage',
        mediaGen: 'Image Gen',
        providers: 'AI Provider',
        harnesses: 'Harnesses',
        bots: 'Bots',
        devices: 'Devices',
        agents: 'Subagents',
        skills: 'Skills',
        mcp: 'MCP Servers',
        hooks: 'Hooks',
        plugins: 'Plugins',
        preferences: 'Preferences',
        account: 'Account',
        cloud: 'Cloud',
        models: 'Models',
      },
      groups: {
        app: 'App',
        agent: 'Agent',
        capabilities: 'Capabilities',
        connections: 'Connections',
      },
      target: {
        machine: 'Machine',
        project: 'Project',
        noProject: 'No Project',
        remoteNoProjectHint: 'Pick a project to manage its Subagents, Skills, MCP Servers, Hooks and Plugins.',
        accessDenied: 'This computer cannot manage the settings of {{name}}',
        accessDeniedHint: 'It is shared for sessions only. To read and change its settings here, grant this computer “{{capability}}” on the device that shares it. That is the same as admin rights.',
      },
      providers: {
        claude: 'Claude Code',
        codex: 'Codex',
      },
    },
    editor: {
      title: 'Editor',
      lsp: {
        title: 'Language Server',
        projectLabel: 'Project languages',
        projectDescription: 'Off by default so projects that do not edit code use zero resources.',
        noProject: 'Open a project to toggle project-level LSP.',
        projectEnabled: 'Language Server enabled for this project',
        projectDisabled: 'Language Server disabled for this project',
        loading: 'Checking language servers…',
        installed: 'Installed · {{version}}',
        installedSystem: 'Installed (system PATH)',
        notInstalled: 'Not installed',
        installing: 'Installing…',
        install: 'Install',
        uninstall: 'Uninstall',
        running: 'Running ({{count}})',
        stop: 'Stop',
        serverEnabled: '{{name}} enabled',
        serverDisabled: '{{name}} disabled',
        installSuccess: '{{name}} installed',
        installFailed: 'Failed to install {{name}}',
        uninstallSuccess: '{{name}} uninstalled',
        stoppedToast: 'Stopped {{name}} for this project',
        searchPlaceholder: 'Search language servers or languages…',
        filterAll: 'All',
        filterInstalled: 'Installed',
        filterEnabled: 'Enabled',
        noMatches: 'No matching language servers',
        manualInstall: 'Manual: {{cmd}}',
        enabledProjectsLabel: 'Projects with LSP enabled',
        disableProject: 'Disable',
        browseRegistry: 'Registry',
        refreshRegistry: 'Refresh registry',
        showingSubset: 'Showing {{shown}} of {{total}} servers — type to search all',
        selectProject: 'Select project',
        filterRecommended: 'Recommended',
        recommendedBadge: 'Recommended',
        detectedLanguages: 'Detected: {{langs}}',
        noDetectedLanguages: 'No supported code files detected',
        addCustom: 'Add Custom',
        editCustom: 'Edit Language Server',
        customName: 'Name',
        customCommand: 'Command / Binary Path',
        customArgs: 'Arguments (space-separated)',
        customLanguages: 'Languages / Extensions (comma-separated)',
        customSave: 'Save',
        customCancel: 'Cancel',
        customBadge: 'Custom',
        serverReplaced: '{{name}} enabled (disabled conflicting: {{disabled}})',
        configureTooltip: 'Configure Language Server in Editor Settings',
        indicatorLabel: 'LSP',
        statusUnconfigured: 'Not Configured',
        statusIdle: 'Standby',
        statusStarting: 'Starting…',
        statusIndexing: 'Indexing…',
        statusReady: 'Ready',
        statusError: 'Error',
        statusNoServer: 'No installed and enabled language server matches this file.',
        statusIdleDetail: '{{name}} starts automatically when a matching file is expanded.',
        statusStartingDetail: 'Starting {{name}}…',
        statusIndexingDetail: '{{name}} is indexing project types; jump to definition may land on imports briefly.',
        statusReadyDetail: '{{name}} is active for this workspace.',
        statusErrorDetail: '{{name}} failed to initialize.',
        multipleServersDetail: '{{count}} language servers configured for this review.',
        shortcutHover: 'Hover docs',
        shortcutHoverKeysMac: 'Option + Hover',
        shortcutHoverKeysOther: 'Alt + Hover',
        shortcutDefinition: 'Go to definition',
        shortcutDefinitionKeysMac: 'Cmd + Click',
        shortcutDefinitionKeysOther: 'Ctrl + Click',
        shortcutAutocomplete: 'Autocomplete',
        shortcutAutocompleteKeys: 'Tab',
        shortcutRename: 'Rename symbol',
        shortcutRenameKeys: 'F2',
        shortcutFormat: 'Format document',
        shortcutFormatKeys: 'Shift + Alt + F',
        restartAction: 'Restart',
        openSettingsAction: 'LSP Settings',
      },
    },
    dshPlugins: {
      bundledTitle: 'Built-in official plugins',
      bundledDescription:
        'Bundled with SuperOne and composed automatically by the core runtime or the selected agent preset. These plugins are read-only.',
      thirdPartyTitle: 'Installed third-party plugins',
      trustTitle: 'Plugins run with full access',
      trustBody:
        'A dsh plugin runs inside SuperOne with the same privileges as the app itself \u2014 it can read your files, run commands, and reach the network. There is no sandbox. Install one only if you trust its author, the way you would an editor extension.',
      npmPlaceholder: 'npm package name, e.g. @scope/dsh-tool-example',
      installFromNpm: 'Install',
      installFromFolder: 'From folder\u2026',
      installed: 'Installed {{name}} {{version}}.',
      unmetDeps: 'It declares dependencies that were not installed ({{deps}}); it only works if it bundled them.',
      empty: 'No third-party plugins installed.',
      refresh: 'Refresh plugins',
      uninstall: 'Uninstall',
      rootPath: 'Plugins live in {{path}}',
      scope: {
        core: 'Core',
        standard: 'Standard',
        code: 'PTC',
        minimal: 'Minimal',
        cordis: 'Creator',
      },
      status: {
        mounted: 'Active',
        unresolved: 'Missing files',
        failed: 'Failed to load',
        disabled: 'Disabled',
      },
    },
    harnesses: {
      title: 'Harnesses',
      subtitle: 'Enable agent runtimes on this Mac. Managed harnesses download on demand.',
      hint: 'Only enabled and ready harnesses appear in new-session pickers.',
      loading: 'Loading harness catalog…',
      enable: 'Enable',
      disable: 'Disable',
      enabled: 'Enabled {{id}}',
      disabled: 'Disabled {{id}}',
      installing: 'Downloading runtime…',
      progress: '{{received}} / {{total}} ({{pct}}%)',
      needsAuth: 'Sign in required before this harness can run turns.',
      sourceManaged: 'Managed download',
      sourceExternal: 'External (PATH / config)',
      groupEnabled: 'Enabled',
      groupDisabled: 'Disabled',
      dragHandle: 'Drag to reorder',
      selectHint: 'Select a harness to manage',
      experimentalBadge: 'Experimental',
      experimentalAcpHint:
        'This ACP agent is experimental. Enabling it only shows it in session pickers — install the agent binary separately if needed.',
      configSection: 'Configuration',
      cliInstall: harnessCliInstallEn,
      fields: {
        source: 'Source',
        version: 'Version',
        command: 'Command',
      },
      desc: {
        claude: 'Claude Code runtime (Agent SDK binary). Downloads on enable when not bundled.',
        codex: 'OpenAI Codex app-server binary. Downloads on enable when not bundled.',
        deepseek: 'Experimental in-process DeepSeek Harness runtime. Requires a DeepSeek API key.',
        opencode: 'OpenCode CLI / server. External runtime resolved from PATH or config.',
        cursor: 'Cursor Agent SDK harness. Managed in-process runtime; requires a Cursor User API Key.',
        acpGrok: 'Grok via the Agent Client Protocol.',
        acpAntigravity: 'Google Antigravity via the Agent Client Protocol.',
        experimentalAcp: 'Optional ACP agent detected on this machine.',
      },
      ids: {
        claude: 'Claude Code',
        codex: 'Codex',
        deepseek: 'DeepSeek',
        opencode: 'OpenCode',
        cursor: 'Cursor',
        'acp-grok': 'Grok (ACP)',
        'acp-antigravity': 'Antigravity',
      },
      codexAccount: {
        usageUnavailable: 'Usage is unavailable. Refresh to try again.',
        multiDescription: 'Choose an account for each new conversation. The first account becomes the default; changing the default leaves existing conversations unchanged.',
        empty: 'Add a ChatGPT account to get started.',
        pendingAccount: 'ChatGPT Account',
        defaultAccount: 'Default',
        setDefault: 'Set as Default',
        addAccount: 'Add Account',
        signedOut: 'Signed Out',
        unavailable: 'Account status is unavailable. Try refreshing.',
        loginFailed: 'Sign-in failed or timed out. Try again.',
        title: 'ChatGPT Accounts',
        description: 'Sign in through the official Codex flow. Codex stores the credentials; SuperOne never reads or saves your tokens.',
        email: 'Email',
        plan: 'Plan',
        signIn: 'Sign In with ChatGPT',
        signOut: 'Sign Out',
        removeAccount: 'Remove Account',
        signingIn: 'Waiting for sign-in…',
        signInOpened: 'Continue signing in in your browser',
        signInComplete: 'ChatGPT sign-in complete',
        signOutComplete: 'Signed out of ChatGPT',
        cancel: 'Cancel',
        deviceCodeTitle: 'Enter this one-time code',
        deviceCodeDescription: 'The verification page opened in your browser. Enter the code there to sign in to the remote node.',
        copyCode: 'Copy code',
        openPage: 'Open sign-in page',
        codeCopied: 'Code copied',
        noProject: 'Open a project before managing the Codex account.',
        refresh: 'Refresh account status',
      },
      cursor: {
        apiKeyTitle: 'Cursor User API Key',
        apiKeyDescription: 'Create a key at the Cursor dashboard. Desktop login alone is not enough for the SDK.',
        apiKeySaved: 'Cursor API key saved',
        apiKeyConfigured: 'API key saved ({{name}})',
        apiKeyConfiguredAnonymous: 'on file',
        apiKeyMissing: 'No API key saved yet',
        apiKeyReplacePlaceholder: 'Paste a new key to replace…',
        saveKey: 'Save',
        replaceKey: 'Replace',
        cloudTitle: 'Cursor Cloud Agents',
        cloudDescription: 'Secondary runtime (bc-*). Local project chat remains the default when off.',
        cloudEnabled: 'Cursor cloud runtime enabled',
        localEnabled: 'Cursor local runtime enabled',
        autoCreatePr: 'Auto-create PR when cloud agent finishes',
        workOnCurrentBranch: 'Work on current branch',
        saveRuntime: 'Save Cursor runtime',
        modelsTitle: 'Models',
        modelsDescription: 'Choose which Cursor models appear in the chat model picker.',
        modelsEmpty: 'No models loaded yet. Save an API key and refresh the harness.',
        modelsEnableAll: 'Enable all',
        modelsDisableAll: 'Disable all',
        settingSourcesTitle: 'Local settings sources',
        settingSourcesDescription:
          'Which on-disk Cursor layers local agents load (.cursor/ rules, hooks, MCP). Cloud always loads project/team/plugins.',
        settingSourceProject: 'Project (.cursor/)',
        settingSourceUser: 'User (~/.cursor/)',
        settingSourcePlugins: 'Plugins',
        mcpAppsCompatTitle: 'MCP Apps Compatibility',
        mcpAppsCompatDescription:
          "SuperOne will launch the session's local MCP App servers itself, outside Cursor's team MCP allowlist, network controls, and any Cursor sandbox. Off by default. Changes apply at the next runtime start or rebuild; sandboxed sessions keep native routing.",
        envVarsTitle: 'Cloud env vars',
        envVarsDescription: 'KEY=value lines injected into cloud agent shells (encrypted at rest by Cursor). Names cannot start with CURSOR_.',
        envVarsPlaceholder: 'STAGING_API_TOKEN=…',
        forceRecoverTitle: 'Force recover stuck local run',
        forceRecoverDescription:
          'Expires a wedged local Cursor run (AgentBusyError) so the active session can send again. Requires an open Cursor session.',
        forceRecoverAction: 'Force recover',
        forceRecoverNeedSession: 'Open a Cursor chat session first.',
        forceRecoverLocalOnly: 'Force recover is local-only. Turn off Cloud Agents or cancel the cloud run instead.',
        forceRecoverDone: 'Force recover sent',
        cloudAgentsTitle: 'Cloud agents',
        cloudAgentsEmpty: 'No cloud agents yet.',
        cloudAgentsRefresh: 'Refresh',
        cloudAgentsArchive: 'Archive',
        cloudAgentsDelete: 'Delete',
        browserLogin: 'Log in with browser',
        browserLoginDescription: 'Mint a User API Key via Cursor browser login (SDK). The key is stored in SuperOne.',
        browserLoginDone: 'Logged in{{email}}',
        browserLogout: 'Clear SDK login store',
        toolPresetTitle: 'Local tool restrictions',
        toolPresetDescription: 'Limit built-in tools for local agents (SDK tools/disallowedTools). Cloud ignores this.',
        toolPresetDefault: 'Default (full)',
        toolPresetReadonly: 'Read-only',
        toolPresetNoShell: 'No shell',
        usageTitle: 'Agent usage',
        usageRefresh: 'Load usage',
        usageEmpty: 'Enter a Cursor agent id (local or bc-*) to load billed usage.',
        usageTokens: 'Tokens: in {{input}} · out {{output}} · total {{total}}',
        usageCost: 'Cost: {{charged}}¢ charged ({{raw}}¢ raw)',
      },
      states: {
        disabled: 'Disabled',
        missing: 'Missing',
        installing: 'Installing',
        needs_auth: 'Needs auth',
        ready: 'Ready',
        incompatible: 'Incompatible',
        error: 'Error',
      },
    },
    remote: {
      pageTitle: 'Remote Control',
      tabs: {
        thisComputer: 'Control This Computer',
        thisMac: 'Control This Mac',
        otherDevices: 'Control Other Devices',
      },
      deviceKind: { mac: 'Mac', pc: 'PC', linux: 'Linux', phone: 'Phone', server: 'Server' },
      thisDevice: {
        mobile: {
          title: 'Mobile',
          description: 'Phones paired to monitor and control this SuperOne.',
          empty: 'No phones paired yet.',
        },
        mobileApp: {
          title: 'Get SuperOne Mobile App',
          titleAlpha: 'Get SuperOne Alpha Mobile App',
          ios: 'iOS · TestFlight',
          android: 'Android · APK',
          version: '{{version}} (build {{build}})',
          unavailable: 'Not available yet',
          unreachable: 'Could not load the download links.',
          copyLink: 'Copy Link',
          testflightLinkCopied: 'TestFlight link copied',
          apkLinkCopied: 'APK download link copied',
          retry: 'Retry',
        },
        desktop: {
          title: 'Desktop',
          empty: 'No desktops paired yet.',
          pairedAt: 'Paired {{date}}',
          hostError: 'Paired desktops cannot connect: {{error}}',
          removed: '{{name}} can no longer run tasks here',
          accessOff: 'Access Off',
          allow: 'Allow {{name}} to run tasks here',
          allowUpdate: 'Allow Paired Desktops to Update SuperOne',
          allowUpdateHint: 'A paired desktop on a newer version updates this computer to match. SuperOne restarts and continues the sessions that were running.',
          grantedTitle: 'Desktop Paired',
          grantedBody: 'Your phone allowed {{name}} to run tasks on this computer.',
          pairing: {
            scan: 'Scan with the SuperOne app on a phone paired with the desktop that will control this computer.',
            grants: "The paired desktop runs tasks here with this computer's accounts, API keys, files and tools.",
            prompt: 'Enter the code shown on {{phone}} to let {{name}} run tasks on this computer.',
            granted: '{{name}} is finishing pairing and will appear here.',
            expired: 'The pairing code expired. Start again.',
            cancelled: 'Pairing was cancelled on the phone.',
            failed: 'Pairing stopped: {{message}}',
          },
        },
      },
      otherDevices: {
        title: 'Other devices',
        subtitle:
          'Run projects, terminals, and agents on remote machines. They keep running after you disconnect.',
      },
      addDesktop: {
        button: 'Add Desktop',
        title: 'Add Desktop',
        description: 'Scan with the SuperOne app on a phone paired with the desktop you want to control.',
        waiting: 'Waiting for your phone…',
        codeTitle: 'Enter This Code on Your Phone',
        codeHint: 'Your phone checks it before letting this computer control {{name}}.',
        pairing: 'Pairing with {{name}}…',
        paired: '{{name}} added',
        retry: 'Try Again',
        errors: {
          qrExpired: 'The code expired before your phone finished. Try again.',
          cancelled: 'Pairing was cancelled on the phone.',
          invalid: 'The other computer sent a pairing code this app cannot read. Update both and try again.',
          unsupportedVersion: 'The other computer runs a newer SuperOne. Update this app and try again.',
          expired: 'The pairing code expired. Try again.',
          used: 'The pairing code was already used. Try again.',
          rejected: 'The other computer did not accept the pairing. Try again.',
          unreachable: 'Could not reach the other computer. Check that it is awake and on a network this computer can reach.',
          channelRequired: 'The other computer only accepts encrypted connections. Update this app and try again.',
          channelAuth: 'The encryption key did not match the other computer. Try again.',
        },
      },
      channels: {
        addDevice: 'Add Device',
        empty: 'No devices yet',
        desktop: {
          title: 'Desktop',
          description: 'Connect to another SuperOne desktop over the network.',
        },
        ssh: {
          title: 'SSH',
          description: 'Bootstrap or pair a headless superone node over SSH.',
        },
        tailscale: {
          title: 'Tailscale',
          description: 'Reach a node on your tailnet without opening ports.',
        },
        localLab: {
          title: 'Local lab',
          description:
            'Dev-only: pair to a host-process superone node on loopback (remote protocol, host credentials).',
          connect: 'Connect lab',
          reconnect: 'Reconnect lab',
          offline: 'Lab offline',
          online: 'Lab online',
          startHint: 'Start the lab first: {{cmd}}',
          connectSuccess: 'Connected to local lab',
          connectSuccessExisting: 'Reconnected to local lab',
          refreshStatus: 'Refresh',
        },
      },
      mesh: {
        title: 'Device Mesh & Remote Control',
        subtitle: 'Manage every reachable device centered on this computer, its access grants, and cross-device capabilities.',
        treeTitle: 'Reachable Devices',
        treeHint: 'Click any node to inspect capabilities, grants, and connection settings.',
        graph: {
          zoomIn: 'Zoom In',
          zoomOut: 'Zoom Out',
          resetView: 'Center Graph',
          switchToTopology: 'Topology Layout',
          switchToRadial: 'Radial Layout',
          filterAll: 'All',
          filterControlled: 'Control Other Devices',
          filterControllers: 'Control This Device',
          closeInspector: 'Close Panel',
          legendOnline: 'Mesh Online',
          legendLegacy: 'Legacy Pairing',
          legendOffline: 'Offline / Paused',
          legendRoles: 'Arrows point from controller to worker',
          mobileAppButton: 'Mobile App',
          clickToInspect: 'Click node to manage',
        },
        thisDevice: 'This Device',
        centerBadge: 'Center',
        ownerBadge: 'Owner',
        adminBadge: 'Admin',
        memberBadge: 'Member',
        legacyBadge: 'Legacy Pairing',
        passedOnBadge: 'Passed On',
        viaDevice: 'via {{name}}',
        grantCount: '{{count}} grants',
        noGrants: 'No grants',
        fullControlCount: 'Full Control',
        suspendedStatus: 'Suspended',
        needsUpgradeStatus: 'Needs Upgrade',
        emptyTree: 'Only this device is in your mesh right now. Add a phone, SSH host, or desktop to get started.',
        selector: {
          label: 'Mesh: {{name}}',
          none: 'No Mesh',
          unnamed: 'Mesh',
          defaultName: 'My Devices',
          devices_one: '{{count}} device',
          devices_other: '{{count}} devices',
          left: 'Left, Select to Return',
          returnTo: 'Return to {{name}}',
          forget: 'Forget {{name}}',
          create: 'New Mesh…',
          join: 'Join Mesh…',
        },
        roles: {
          title: 'Role',
          controller: 'Controller',
          controllerDescription: 'Controls other devices',
          worker: 'Worker',
          workerDescription: 'Lets others control it',
          last: 'A device keeps at least one role',
          phoneOnly: 'A phone is always a controller',
          onlyController: 'Keep at least one desktop or phone as a controller',
          giveUp: 'Turn Off Controller',
          giveUpQuestion: 'This device will no longer control other devices. Only another controller can turn this back on.',
          changeOnController: 'Change on a controller',
          changeOn: 'Change on {{name}}',
        },
        allowControlHint: {
          paired: 'While off, no previously paired device can control this computer. Meshes are not affected.',
          all: 'While off, neither paired devices nor mesh members can control this computer',
        },
        personal: {
          resources: 'Available Resources',
          connection: 'Connection',
          agent: 'Agent',
          tools: { browser: 'Browser', computer: 'Computer', device: 'Simulators', 'ai.provider': 'AI Services' },
          cpu: 'CPU',
          os: 'System',
          memory: 'Memory',
          unifiedMemory: 'Unified Memory',
          gpu: 'GPU',
          vram: 'VRAM',
          memoryUsed: '{{used}} Used',
          gpuMemory: '{{total}} VRAM',
          whenOnline: 'Shown when the device is online',
          closed: 'Not available to other devices',
          notController: 'This computer is not a controller, so it cannot use this device',
          noResources: 'Nothing to use on this device yet',
          remove: 'Remove Device',
          removeQuestion: 'Remove {{name}}? It disconnects at once, and comes back only when it is added again.',
          leaveQuestion: 'Leave this mesh? This computer goes offline in it, and can return without a code.',
        },
        create: {
          title: 'New Mesh',
          description: 'Devices you add use each other according to their roles. Your other meshes stay online.',
          name: 'Name',
          submit: 'Create',
        },
        addMenu: {
          button: 'Add Device',
          addPhone: 'Add Phone',
          addSshHost: 'Add SSH Host',
          addDesktop: 'Add Desktop',
          joinMesh: 'Join Another Mesh',
          adminOnly: 'Only a device that manages this mesh can add devices.',
        },
        addSsh: {
          title: 'Add SSH Host',
          description: 'Connect over SSH, install SuperOne if needed, and join the host to this mesh.',
          joining: 'Joining the mesh…',
        },
        leave: {
          modeLabel: 'How to Leave',
          returnsTo: "This device returns to {{name}}'s mesh.",
          alone: 'Leave Alone',
          unreachable: 'The rest of the mesh then cannot reach: {{names}}',
          withBrought_one: 'Leave With the Member I Brought',
          withBrought_other: 'Leave With the {{count}} Members I Brought',
          notMoved: 'Could not take along: {{names}}. They stay in this mesh.',
        },
        profiles: {
          ownedBy: "{{name}}'s mesh",
          forget: 'Forget',
          forgetTitle: 'Forget This Mesh',
          forgetDescription: 'The saved roster and this device\'s roster key for that mesh are deleted. Returning needs a new code.',
        },
        status: {
          notInMesh: 'Not in a Device Mesh',
          notInMeshHint: 'Create a mesh owned by this computer or join an existing mesh with an invite link.',
          createMesh: 'Create Mesh',
          joinMesh: 'Join Mesh',
          leaveMesh: 'Leave Mesh',
          leaveConfirmTitle: 'Leave Device Mesh',
          leaveConfirmDescription: 'This device stops serving this mesh and returns to the mesh it was in before, if any. The mesh stays in the mesh menu, so this device can return without a code.',
          frozenWarning: 'Roster is frozen due to conflicting ownership handovers. Review devices before making changes.',
          meshIdLabel: 'Mesh ID',
          refreshDevices: 'Refresh Devices',
          refreshing: 'Refreshing devices…',
          reconnect: 'Reconnect',
          checked: 'Device check completed at {{time}}',
          empty: 'No other computers or nodes found.',
          connected: 'Connected',
          noGrants: 'No capabilities shared with you',
          noRoute: 'No route available',
          refused: 'Connection refused',
          failed: 'Connection failed',
          managed: 'Managed by an existing connection',
          deviceCount: '{{count}} reachable devices',
        },
        inspector: {
          selfTitle: 'This Device',
          memberTitle: 'Mesh Member',
          legacyTitle: 'Legacy Device',
          categoryDesktop: 'Full Client',
          categorySelf: 'This Device · Full Client',
          categoryNode: 'Remote Node',
          categoryPhone: 'Phone',
          meshHubTitle: 'Mesh & Connections',
          meshHubDescription: 'Create a mesh or link with another desktop to merge networks, and connect nodes or phones.',
          linkDesktopMesh: 'Link Desktop Mesh',
          shareFilterTitle: 'Shared Capabilities',
          shareFilterAll: 'Default (All Clients)',
          shareFilterClientHint: 'Configure capabilities shared with {{name}}.',
          shareFilterNoClients: 'No connected clients yet. Invite a desktop, node, or phone to customize per-client sharing.',
          incomingSummaryTitle: 'Capabilities Shared With This Device',
          incomingSummaryDescription: 'Summary of remote nodes and desktop capabilities available to this device.',
          incomingSummaryEmpty: 'No remote devices are sharing capabilities with this device yet.',
          controlledRoleTitle: 'Remote Capabilities (Controlled)',
          controllerRoleTitle: 'Access to This Device (Controller)',
          tabControlled: 'I Control It',
          tabSharing: 'It Controls Me',
          nodeConnectionTitle: 'Node Connection',
          passedOnOnlyHint: 'Reachable via {{name}}. Permissions are managed on the forwarding device.',
          phoneAccessTitle: 'Phone Access',
          dangerZone: 'Danger Zone',
          offeredTitle: 'Offered Capabilities',
          offeredDescription: 'Disable a capability here to stop offering it to every device in the mesh.',
          governanceTitle: 'Mesh Governance',
          activityTitle: 'Recent Activity',
          activityEmpty: 'No cross-device capability calls recorded yet.',
          activityDirect: 'Direct caller',
          activityReported: 'Reported chain',
          suspendLabel: 'Pause Access',
          resumeLabel: 'Resume Access',
          offersToMe: 'Available to Me',
          offersToMeEmpty: 'This device has not offered anything to you yet.',
          remoteGrantsTitle: 'What {{name}} Lets Me Use',
          remoteGrantsDescription: 'Saved on {{name}}. Agents here can use these capabilities on it.',
          remoteGrantsLoading: 'Reading grants from {{name}}…',
          remoteGrantsError: 'Could not read grants from {{name}}: {{message}}',
          remoteGrantsRetry: 'Retry',
          moreActions: 'More Actions',
          copyFingerprint: 'Copy Fingerprint',
          fingerprintCopied: 'Fingerprint copied',
          handoverButton: 'Hand Over Ownership',
          makeAdmin: 'Make Admin',
          removeAdmin: 'Remove Admin',
          handoverTitle: 'Hand Over Ownership',
          joinMesh: 'Join Mesh',
          handoverDescription: 'Transfer mesh ownership to {{name}}. This cannot be undone from this device.',
          handoverConfirm: 'Transfer Ownership',
          removeButton: 'Remove from Mesh',
          removeConfirmTitle: 'Remove {{name}}',
          removeConfirmDescription: 'Close active sockets, revoke all local grants, and refuse legacy credentials from this device.',
        },
        grants: {
          title: 'Capability Grants',
          description: 'Choose which capabilities on this device {{name}} may use.',
          copyFrom: 'Copy From',
          fullTrustBadge: 'Full Trust',
          fullTrustHint: 'Grants code execution or credential access as this device.',
          fromAdminRole: 'Held as mesh admin',
          offOnDevice: 'Switched off on this device',
          blockedOnDevice: 'Blocked on this device',
          block: 'Block {{capability}} on this device',
          unblock: 'Unblock {{capability}}',
          blockHint: 'A block is set only here. No grant written through the mesh and no admin can lift it.',
          fullControl: 'Full Control',
          fullControlDescription: 'Use every capability on this device except admin, including running code and reading credentials.',
          advancedTitle: 'Advanced',
          capabilityDescriptions: {
            agent: 'Open sessions, edit files, and use terminals and git',
            browser: 'Read and operate browser tabs',
            computer: 'Screen, mouse, and keyboard control',
            device: 'Boot, configure, and capture simulators and devices',
            'ai.provider': 'Speech, image, and model calls without exposing keys',
            access: 'Change settings and grants, the same as an admin',
          },
          passedOnTitle: 'Passed-On Capabilities',
          passedOnOrigin: 'Origin',
          passedOnPath: 'Path',
          forwardedTitle: 'Pass On From Other Devices',
          forwardedDescription: 'Capabilities this device holds from other devices. {{name}} uses them through the devices on the path, which can see that traffic.',
          heldThrough: 'Path: {{path}}',
          heldUnreachable: 'not connected now',
          notHeld: 'This device holds nothing from {{name}} now. Nothing is passed on until it does.',
          stepNotCovered: 'Not covered by what this device holds now',
          notHeldError: 'This device does not hold that capability from the other device, so it cannot pass it on.',
          originNode: 'Remote Node',
          originDesktop: 'Full Client',
          writtenBy: 'Written by {{name}}',
          scopeAll: 'All',
          scopeHarnesses: 'Harnesses',
          scopeDeviceKinds: 'Device Kinds',
          capabilityNames: {
            agent: 'Agent & Workspace',
            browser: 'Browser Control',
            computer: 'Computer Use',
            device: 'Simulators & Devices',
            'ai.provider': 'AI Provider',
            access: 'Device & Access Admin',
          },
        },
        admit: {
          phoneTitle: 'Add Phone',
          phoneDescription: 'Join a phone to this mesh.',
          phoneHint: 'Scan with SuperOne on your phone.',
          desktopTitle: 'Add Desktop',
          desktopDescription: 'Send the link to the other desktop and give its user the code separately. They enter both in Join Another Mesh.',
          linkLabel: 'Invite Link',
          copyLink: 'Copy Link',
          codeApart: 'The link alone cannot join. Share the code by another way.',
          adminPhoneHint: 'An admin phone of the joining desktop\'s mesh can scan this, pick the desktop and enter the code.',
          waiting: 'Waiting for the device to join…',
          codeLabel: 'Confirmation Code',
          copied: 'Copied to clipboard',
          admittedSuccess: 'Device joined the mesh',
          expired: 'This invite expired. Start a new invite to try again.',
          rejected: 'The join request was rejected.',
          failed: 'Could not admit the device: {{message}}',
          retry: 'Generate New Code',
        },
        join: {
          title: 'Join an Existing Mesh',
          description: 'Paste the invite link from a device of that mesh and enter its 6-digit code.',
          inviteLabel: 'Invite Link',
          invitePlaceholder: 'superone://mesh?channel=…',
          codeLabel: '6-Digit Code',
          codePlaceholder: '123456',
          replaceWarning: 'This device is in a mesh. It stays in the mesh menu, so this device can switch back without a code.',
          roleLabel: 'Role of This Computer',
          carryLabel: 'Bring Along',
          carryHint: 'Members this device manages and reaches now. Each joins the new mesh with this device.',
          notMoved: 'Not moved: {{names}}. They stay in the previous mesh.',
          submit: 'Join Mesh',
          joining: 'Joining…',
          joinedSuccess: 'Joined Device Mesh',
        },
      },
    },
    environments: {
      title: 'Execution Environments',
      subtitle:
        'Each environment is a place where SuperOne runs projects, terminals, and agents. Remote nodes keep running after you disconnect.',
      connect: 'Connect',
      disconnect: 'Disconnect',
      forget: 'Remove',
      rename: 'Rename',
      create: 'Create',
      thisComputer: 'This computer',
      retryNow: 'Retry',
      repairPairing: 'Repair pairing',
      forgetConfirm:
        'Remove "{{label}}" from this computer? The remote service keeps running; only local credentials are erased.',
      addSuccess: 'Environment connected',
      credentialInMemoryOnly:
        'OS secure storage is unavailable, so this credential is kept in memory only and will be lost when SuperOne quits.',
      path: {
        label: 'Connected via',
        lan: 'LAN',
        tailscale: 'Tailscale',
        relay: 'Relay',
        ssh: 'SSH',
        direct: 'Direct',
      },
      noSessionsCapability:
        'This node does not advertise agent sessions yet. Terminal and workspace operations still work.',
      nodeOutdated:
        'This node runs SuperOne CLI {{remoteVersion}}; this desktop ships {{targetVersion}}. Older nodes can report stale model catalogs and fail to run turns.',
      nodeOutdatedManual:
        'Upgrade it on the host with `npm install -g @super-one/cli@alpha`, then restart the node.',
      olderProtocolVersion: '(older protocol)',
      upgradeNode: 'Upgrade Node',
      upgradingNode: 'Upgrading node…',
      desktopOutdated: 'This desktop runs SuperOne {{remoteVersion}}; this one runs {{targetVersion}}. It updates itself unless that is turned off in its Remote Control settings.',
      desktopOutdatedManual: 'This desktop runs SuperOne {{remoteVersion}}; this one runs {{targetVersion}}. Update SuperOne on that computer.',
      updateDesktop: 'Update SuperOne',
      redeployDevNode: 'Redeploy Dev Build',
      upgradeNodeSuccess: 'Node upgraded to {{version}}',
      redeployDevNodeSuccess: 'Dev node redeployed ({{version}})',
      accessOff: 'That device turned off access for this computer. It reconnects once access is back on.',
      accessPaused: 'Control paused on that computer',
      offline: 'Offline',
      state: {
        available: 'Not Connected',
        connecting: 'Connecting',
        synchronizing: 'Syncing',
        connected: 'Connected',
        disconnected: 'Disconnected',
        backoff: 'Retrying',
        blocked: 'Blocked',
      },
      blockReason: {
        auth: 'Authentication failed',
        protocol_incompatible: 'Incompatible protocol version',
        revoked: 'Credential revoked',
        invalid_config: 'Invalid configuration',
        identity_conflict: 'Node identity mismatch',
        user: 'Disconnected by user',
      },
      add: {
        trigger: 'Add Environment',
        title: 'Add Remote Environment',
        description:
          'Bootstrap a remote node over SSH. Pairing runs automatically during install; afterward the desktop reconnects with stored credentials.',
        titleSsh: 'Add Device via SSH',
        descriptionSsh:
          'Pick a Host from your local SSH config, or add a new host manually.',
        sshTab: 'Over SSH',
        manualTab: 'Manual',
        knownHostsTab: 'Known Hosts',
        addNewHostTab: 'Add New Host',
        sshHostsLabel: 'SSH Host',
        sshHostsHint:
          'Hosts from your local ~/.ssh/config. System OpenSSH resolves User, Port, and keys.',
        sshHostsEmpty:
          'No Host entries in ~/.ssh/config. Switch to Add New Host to enter a destination.',
        sshPickRequired: 'Select an SSH host from the list.',
        sshManualOption: 'Enter manually…',
        manualSshSection: 'SSH connection',
        destination: 'SSH Destination',
        destinationHint: 'user@host, or a Host alias from ~/.ssh/config.',
        autoInstallHint:
          'If superone is missing, the desktop installs @super-one/cli from npm over SSH (pinned version). Key-based SSH or ssh-agent is required.',
        uploadInstallHint:
          'Development mode: upload a local superone dist tarball over SSH instead of using npm.',
        advanced: 'Advanced',
        autoDetected: 'Auto-detect / install',
        remoteExec: 'Remote Executable',
        remoteExecHint:
          'Optional. Absolute path to superone on the remote host. Leave blank to probe PATH and install if missing.',
        remotePort: 'Node Port',
        sshPort: 'SSH Port',
        identityFile: 'Identity File',
        identityFileHint:
          'Optional. Only needed when the key is not in ssh-agent or ~/.ssh/config.',
        label: 'Label',
        progress: {
          probing: 'Probing remote host…',
          build: 'Building dev CLI from source…',
          npm: 'Installing @super-one/cli…',
          upload: 'Uploading package…',
          starting: 'Starting node…',
          pairing: 'Pairing…',
        },
        submit: 'Connect',
      },
    },
    appearance: {
      title: 'Appearance',
      interface: 'Interface',
      palette: {
        customize: 'Customize {{harness}} Color',
        hue: '{{harness}} brand hue',
        advanced: 'Advanced',
        reset: 'Reset',
        resetAll: 'Reset All',
        lightPalette: 'Light palette',
        darkPalette: 'Dark Palette',
        overriddenHues: 'Custom hue overrides ({{count}}) will not follow this slider.',
        customized: '{{count}} customized',
        noCustomizations: 'No customizations',
      },
      theme: {
        label: 'Theme',
        system: 'System',
        light: 'Light',
        dark: 'Dark',
      },
    },
    browser: {
      title: 'Browser',
      preferences: {
        title: 'Preferences',
      },
      profiles: {
        title: 'Profiles',
        enable: 'Enable Multiple Profiles',
        description: 'Isolate cookies, logins, and site storage per profile.',
        create: 'New Profile',
        createTitle: 'New Profile',
        nameLabel: 'Name',
        namePlaceholder: 'e.g. Work, Testing',
        shareOnCreate: 'Allow Agent to Use This Profile',
        badgeUser: 'User Default',
        badgeAgent: 'Agent Default',
        sharedDesc: 'Available to Agent',
        setUserDefault: 'Set User Default',
        setAgentDefault: 'Set Agent Default',
        clearData: 'Clear Profile Data',
        cleared: 'Profile data cleared',
        renamed: 'Profile renamed',
        deleted: 'Profile deleted',
        deleteTitle: 'Delete Profile',
        deleteConfirm: 'Deleting "{{name}}" will close any open tabs using it and clear all its cookies and site storage.',
        footnote: 'Bookmarks and download history are shared across profiles.',
      },
      ownBrowser: {
        title: 'External Browsers',
        installTitle: 'Install Extension',
        installAnother: 'Install in Another Browser',
        connectedStatus: 'Connected',
        disabledStatus: 'Connected · Control disabled',
        controlToggle: 'Allow browser control',
        allConnected: 'All supported browsers are connected.',
        unknownBrowser: 'Browser',
        disconnected: {
          label: 'Extension Not Loaded',
          description: 'Browser tools can drive your own Chrome, Edge, Brave, Arc, or Chromium after this extension is loaded.',
        },
        connected: {
          label: 'Extension Connected',
          description: 'Each browser with this extension connected is controlled on its own. Mention one to drive it with the browser tools. A Chromium browser without the extension stays on Computer Use when that is on. After an app update, reload the extension in that browser.',
        },
        drag: 'Drag Folder',
        show: 'Show in Finder',
        steps: {
          choose: 'Choose the browser to install it in.',
          open: 'Open its extensions page and turn on Developer mode. macOS may ask you to allow SuperOne to control that browser.',
          drag: 'Drag this folder onto that page. The browser installs it as an unpacked extension. After an app update, reload it there.',
          openPage: 'Open Page',
          copyAddress: 'Copy Address',
          copied: 'Copied',
          openFailed: 'Could not open {{browser}}. Copy the address and paste it into the address bar.',
        },
      },
      downloadDir: {
        label: 'Download Directory',
        description: 'Where files downloaded in the built-in browser are saved. The agent may override it per download.',
        usingSystemDefault: 'Using the system Downloads folder.',
        change: 'Change',
        reset: 'Use the system Downloads folder',
      },
      userAgent: {
        label: 'User-Agent',
        description: 'Identity sent by the built-in browser. Chrome hides Electron so sites like WeChat Channels do not block it.',
        inheritGlobal: 'Use global setting',
        customPlaceholder: 'Enter custom User-Agent string',
        saveCustom: 'Apply',
        presets: {
          superone: 'SuperOne (Default)',
          chrome: 'Chrome',
          safari: 'Safari',
          mobile: 'Mobile (iPhone)',
          custom: 'Custom',
        },
      },
      cdp: {
        label: 'Chrome DevTools Protocol (CDP)',
        description: 'Routes the built-in browser tools to their CDP implementation, and unlocks the file-upload tool.',
      },
      webmcp: {
        title: 'WebMCP page tools',
        description: 'Let the agent discover tools registered by secure pages in the built-in browser.',
        restartNote: 'Restart SuperOne after changing this setting.',
        grants: {
          title: 'Trusted sites',
          empty: 'No sites are trusted to offer page tools.',
          remove: 'Stop trusting this site',
          toolCount: '{{count}} tools trusted',
        },
      },
      experimental: {
        title: 'Experimental Tools',
        description: 'These browser tools are experimental and off by default. Enable each individually — when off, the tool is not exposed to the agent at all.',
        requiresCdp: 'Requires CDP to be enabled.',
        cookies: {
          label: 'Cookie Reading',
          description: 'Let the agent read the page cookies, including httpOnly session cookies. Values are truncated, but this still exposes login credentials to the model.',
        },
        emulate: {
          label: 'Device Emulation',
          description: 'Let the agent override viewport size, device scale, mobile mode, user agent, color scheme, timezone, locale, and geolocation for the page. Overrides persist until reset or the tab is closed.',
        },
        mock: {
          label: 'Network Mocking',
          description: 'Let the agent intercept and modify requests and responses — including login credentials and cookies. Only enable in trusted scenarios; misuse can hang pages (reload the tab to recover).',
        },
      },
    },
    terminal: {
      title: 'Terminal',
      rules: {
        title: 'Always-Allowed Commands',
        description: 'Commands you approved with "Always allow in this project". Each rule is a regular expression matched against the whole command; a matching command runs in a terminal tab without asking again. Remove a rule to be asked next time.',
        empty: 'No commands are always allowed yet.',
        remove: 'Remove this rule',
        error: 'Could not load the rules.',
        retry: 'Retry',
        remoteBadge: 'Remote',
      },
    },
    computerUse: {
      title: 'Computer Use',
      enable: {
        label: 'Enable Computer Use',
        description: 'Expose computer_* tools to the agent. Off by default. Requires the SuperOne Computer Use helper app and macOS Accessibility + Screen Recording permissions.',
      },
      pictureInPicture: {
        label: 'Live Picture in Picture',
        description: 'Show a read-only live preview at the top-right of the session currently using Computer Use.',
      },
      dedicatedDisplay: {
        label: 'Dedicated Display',
        description: 'Temporarily move the controlled window to a connected secondary display, then restore it when the turn ends.',
        singleDisplayDescription: 'Connect a secondary display to keep controlled windows off your primary screen.',
        current: 'Current display',
        unavailable: 'Disconnected display',
      },
      allowAll: {
        label: 'Allow All Apps',
        description: 'Skip per-app grants and capture the full desktop. Any app can be observed and controlled while this is on.',
      },
      alwaysAllow: {
        title: 'Always Allow',
        description: 'These apps can be used by Computer Use without a prompt. Session-only grants from chat do not appear here.',
        add: 'Add App',
        empty: 'No always-allowed apps yet. Add from running apps, or choose Always Allow when the agent asks.',
        remove: 'Remove {{app}}',
        searchPlaceholder: 'Filter running apps…',
        loadingApps: 'Loading running apps…',
        emptyRunning: 'No matching running apps. Launch the app first, then add it here.',
      },
      permissions: {
        title: 'macOS Permissions',
        description: 'First enable walks through Accessibility then Screen Recording. You can also request each permission again later.',
        button: 'Request Permissions…',
        buttonGranted: 'Granted',
        requestAccessibility: 'Request…',
        requestScreenRecording: 'Request…',
        opening: 'Requesting…',
        checking: 'Checking…',
        requested: 'Permission guide opened. Drag the floating helper icon into the Privacy list.',
        alreadyGranted: 'Accessibility and Screen Recording are already granted.',
        accessibility: 'Accessibility',
        screenRecording: 'Screen Recording',
        accessibilityGrantedShort: 'Accessibility · granted',
        accessibilityMissing: 'Accessibility · missing',
        screenRecordingGrantedShort: 'Screen Recording · granted',
        screenRecordingMissing: 'Screen Recording · missing',
        helperName: 'SuperOne Computer Use',
        dragHint: 'Drag into System Settings → Privacy',
        stepAccessibility: 'Grant Accessibility',
        stepScreenRecording: 'Grant Screen Recording',
        dragHintAccessibility: 'Drag this icon into the Accessibility list',
        dragHintScreenRecording: 'Drag this icon into the Screen Recording list',
        accessibilityGranted: 'Accessibility granted',
        accessibilityGrantedHint: 'Step 1 is done. Continue to grant Screen Recording.',
        continueToScreenRecording: 'Continue to Screen Recording',
        screenRecordingGranted: 'Screen Recording granted',
        allGrantedHint: 'Both permissions are ready. Computer Use can run.',
        done: 'Done',
        recheck: 'Recheck Permission',
        rechecking: 'Rechecking…',
        recheckStillMissing: 'Still not granted. Enable {{helperName}} in System Settings, then recheck.',
      },
    },
    general: {
      title: 'General',
      privacy: 'Privacy',
      appearance: 'Appearance',
      updates: 'Updates',
      power: 'Power',
      window: 'Window',
      closeAction: {
        label: 'When Closing Main Window',
        ask: 'Ask Every Time',
        askDescription: 'Prompt to choose between minimizing to the system tray or quitting completely.',
        minimizeToTray: 'Minimize to System Tray',
        minimizeToTrayDescription: 'Keep SuperOne running in the background and hide the window to the system tray.',
        updated: 'Window close behavior updated',
        failed: 'Could not update window close behavior',
      },
      tray: {
        open: 'Open SuperOne',
        quit: 'Quit SuperOne',
        closePromptTitle: 'Close SuperOne?',
        closePromptDetail: 'You can keep SuperOne running in the system tray or quit completely.',
        minimizeToTray: 'Close Window',
        quitApp: 'Quit Completely',
        quitConfirmTitle: 'Quit SuperOne?',
        quitConfirmDetailIdle: 'Are you sure you want to exit SuperOne?',
        quitConfirmDetailRunning: 'Running sessions and background tasks will be stopped.',
        quitConfirmButton: 'Quit',
      },
      languageRegion: 'Language & Region',
      terminal: 'Terminal',
      terminalTheme: {
        light: 'Light Color Scheme',
        dark: 'Dark Color Scheme',
      },
      terminalFontSize: {
        label: 'Font Size',
        description: 'Font size for the integrated terminal.',
      },
      terminalFont: {
        label: 'Terminal Font',
        description: 'Monospace font for the integrated terminal, from fonts installed on your system.',
      },
      mermaid: 'Mermaid Diagrams',
      mermaidTheme: {
        light: 'Light Theme',
        dark: 'Dark Theme',
      },
      uiFont: {
        label: 'Interface Font',
        description: 'Font for the app interface, from fonts installed on your system.',
      },
      font: {
        systemDefault: 'System Default',
      },
      analytics: {
        label: 'Usage Analytics',
        description: 'Send anonymous usage data to help improve SuperOne. No personal data or conversation content is collected.',
        enabled: 'Analytics enabled',
        disabled: 'Analytics disabled',
      },
      powerMode: {
        label: 'Power mode',
        system: 'System Default',
        systemDescription: 'Follow the system sleep settings. Work pauses when the computer sleeps.',
        preventIdleSleep: 'Keep Running with Screen Off',
        preventIdleSleepDescription: 'Prevent idle sleep while SuperOne is open. Closing a laptop lid still sleeps normally.',
        lidClosedOnAc: 'Keep Running with Lid Closed on Power',
        lidClosedOnAcDescription: 'Includes screen-off operation and also keeps running with the lid closed while connected to external power.',
        updated: 'Power mode updated',
        confirmTitle: 'Allow closed-lid operation?',
        confirmDescription: 'SuperOne will prevent idle sleep while open. When connected to external power, it will also change the lid-close policy. Disconnecting power restores normal lid behavior; quitting SuperOne restores all normal sleep behavior.',
        warning: 'A closed laptop can remain warm. Keep it ventilated and never place it in a bag while this setting is active.',
        macPermission: 'macOS will request administrator approval once to install SuperOne’s restricted power helper.',
        linuxNote: 'Linux support requires systemd-logind and a desktop policy that honors lid-switch inhibitors.',
        confirm: 'I Understand, Enable',
        failed: 'Could not update the power mode',
      },
      media: 'Media',
      notifications: {
        section: 'Notifications',
        enabled: {
          label: 'Notify when a session needs you',
          description: 'Send a system notification when an agent finishes or is blocked on your input. Suppressed while SuperOne is focused.',
        },
        channels: {
          label: 'Channels',
          desktop: 'Desktop banner',
          phone: 'Phone push',
          webhook: 'Chat webhook',
          sms: 'Text message',
          call: 'Phone call',
          hint: 'Channels other than the desktop banner only carry a bot that needs you. A phone push names the bot and nothing it wrote; a webhook, text or call carries the message.',
          desktopStatus: 'On this computer, when you are not looking at SuperOne.',
          phoneStatus: 'Registered: {{names}}',
          phoneEmpty: 'No phone has registered. Open SuperOne on a paired phone and allow notifications.',
          notSetUp: 'Not set up',
          needsTwilio: 'Needs a Twilio account',
          twilioStatus: 'Twilio, to {{to}}',
          setUp: 'Set Up',
          edit: 'Edit',
          remove: 'Remove',
          test: 'Test',
          testOn: 'Send a test on {{channel}}',
          testSent: 'Test sent.',
          saved: 'Channel saved.',
          keepSecret: 'Leave blank to keep the saved value',
          webhookFormat: 'Webhook format',
          webhookUrl: 'Incoming webhook URL',
          accountSid: 'Account SID',
          authToken: 'Auth Token',
          fromNumber: 'From (your Twilio number)',
          toNumber: 'To (your phone)',
          formats: { slack: 'Slack', discord: 'Discord', feishu: 'Feishu', json: 'JSON' },
        },
        kinds: {
          label: 'Notify me about',
          summaryAll: 'Every kind of interruption',
          summarySome: '{{selected}} of {{total}} kinds',
          permission: 'Tool permission requests',
          question: 'Questions from the agent',
          plan: 'Plan approvals',
          confirm: 'Host confirmations',
          completed: 'Finished runs',
          stalled: 'Stalled collaboration agents',
          agent: 'A bot needs you',
        },
      },
      storage: {
        section: 'Storage',
        label: 'Session Files',
        description: 'Screenshots, recordings, downloads and generated media, kept per session.',
        summary: '{{total}} across {{count}} sessions',
        pending: '{{bytes}} uploading',
        uploadLabel: 'Upload',
        stuck: '{{bytes}} in {{count}} files could not be queued ({{error}})',
        stuckRetry: 'Retry Upload',
        needsRedelivery: '{{bytes}} in {{count}} files sent but never confirmed — re-run the action that produced them',
        retrying: 'Retrying…',
        cleanupLabel: 'Deleted Sessions',
        cleanupDescription: 'Files a deleted session left behind.',
        reclaimable: '{{bytes}} from {{count}} sessions',
        nothingReclaimable: 'Nothing to clean up',
        reclaim: 'Clean Up',
        reclaiming: 'Cleaning up…',
        reveal: 'Show in Folder',
        freed: 'Removed {{bytes}}',
        freedNothing: 'Nothing to remove',
        unreadable: 'Could not read the session files folder',
      },
      imageProvider: {
        label: 'Image Provider',
        description: 'Which provider generates images. Add keys and enable image models in Providers.',
        auto: 'Auto (First Usable)',
      },
      videoProvider: {
        label: 'Video Provider',
        description: 'Which provider generates videos. Add keys and enable video models in Providers.',
        auto: 'Auto (First Usable)',
      },
      speechProvider: {
        label: 'Speech Model',
        description: 'Which model reads replies aloud. Add a key and enable speech models in Providers.',
        auto: 'Auto (First Usable)',
      },
      speechVoice: {
        label: 'Speech Voice',
        description: 'Used when reading replies aloud, and when speech generation does not name a voice. Each provider keeps its own choice.',
        loading: 'Loading…',
        unavailable: 'Add a speech provider first',
        loadFailed: 'Could not load voices',
        fallback: 'Account voices could not be loaded. Showing the built-in voice.',
        saveFailed: 'Could not save the voice',
        retry: 'Retry',
        voiceId: 'Voice ID',
        voiceIdPlaceholder: 'Paste an ElevenLabs voice id',
        useVoiceId: 'Use',
        preview: 'Preview',
        previewStop: 'Stop',
        previewFailed: 'Could not preview this voice',
        previewUnavailable: 'This provider has no voice preview',
        previewInvalid: 'Enter a voice id',
        previewNotFound: 'This account does not have that voice',
        previewMissing: 'This voice has no preview',
      },
      transcriptionProvider: {
        label: 'Transcription Provider',
        description: 'Which provider transcribes audio. Add a key and enable a transcription model in Providers.',
        auto: 'Auto (First Usable)',
      },
      harness: 'Agents',
      defaultHarness: {
        label: 'Default Harness',
        description: 'Primary agent on the new-chat tabs. Auto ranks by recent parent sessions (collaboration children excluded).',
        auto: 'Auto',
        updated: 'Default harness updated.',
      },
      secondaryHarness: {
        label: 'Secondary Harness',
        description: 'Second agent on the new-chat tabs. Auto uses the next rank after the default.',
        auto: 'Auto',
        updated: 'Secondary harness updated.',
        duplicate: 'Secondary harness must differ from the default.',
      },
      harnessOptions: {
        claude: 'Claude Code',
        codex: 'Codex',
        opencode: 'OpenCode',
        deepseek: 'DeepSeek',
      },
      experimental: 'Experimental',
      voice: 'Voice',
      doubaoVoice: {
        frontend: {
          label: 'Voice Model',
          description: 'Codex sessions use Codex Realtime. Other sessions that can send a turn use the model selected here.',
        },
        frontendDoubao: 'Doubao',
        frontendGemini: 'Gemini 4',
        speaker: {
          label: 'Doubao Speaker',
          description: 'The voice used for acknowledgements and spoken summaries.',
        },
        geminiSpeaker: {
          label: 'Gemini Voice',
          description: 'Prebuilt voice used by Gemini 4 Live.',
        },
        speakers: {
          vv: 'VV',
          xiaohe: 'Xiaohe',
          yunzhou: 'Yunzhou',
          xiaotian: 'Xiaotian',
          tim: 'Tim',
          dacey: 'Dacey',
          stokie: 'Stokie',
        },
        geminiVoices: {
          Zephyr: 'Bright',
          Puck: 'Upbeat',
          Charon: 'Informative',
          Kore: 'Firm',
          Fenrir: 'Excitable',
          Leda: 'Youthful',
          Orus: 'Firm',
          Aoede: 'Breezy',
          Callirrhoe: 'Easy-going',
          Autonoe: 'Bright',
          Enceladus: 'Breathy',
          Iapetus: 'Clear',
          Umbriel: 'Easy-going',
          Algieba: 'Smooth',
          Despina: 'Smooth',
          Erinome: 'Clear',
          Algenib: 'Gravelly',
          Rasalgethi: 'Informative',
          Laomedeia: 'Upbeat',
          Achernar: 'Soft',
          Alnilam: 'Firm',
          Schedar: 'Even',
          Gacrux: 'Mature',
          Pulcherrima: 'Forward',
          Achird: 'Friendly',
          Zubenelgenubi: 'Casual',
          Vindemiatrix: 'Gentle',
          Sadachbia: 'Lively',
          Sadaltager: 'Knowledgeable',
          Sulafat: 'Warm',
        },
        apiKey: {
          label: 'Doubao Speech API Key',
          description: 'Stored encrypted on this machine and used only from the main process.',
          placeholder: 'Speech API key',
          save: 'Save Key',
          cancel: 'Cancel',
          change: 'Change Key',
          clear: 'Remove Key',
        },
        geminiApiKey: {
          label: 'Gemini Speech API Key',
          description: 'Stored encrypted on this machine and used only from the main process.',
          placeholder: 'Gemini API key',
        },
      },
      experimentalAgents: {
        label: 'Experimental Agents',
        description: 'Show experimental agents including OpenCode and non-Grok ACP agents. Behavior may change.',
        enabled: 'Experimental agents enabled',
        disabled: 'Experimental agents disabled',
      },
      defaultLaunchPreapproval: {
        label: 'Pre-approve default launches',
        description: 'When an agent starts a built-in agent in this project with your current default settings, it starts without asking you. A launch that changes a setting, targets another project or runs on another machine still asks.',
        enabled: 'Default launches are pre-approved',
        disabled: 'Default launches ask again',
      },
      experimentalBots: {
        label: 'Bots',
        description: 'A main bot that creates and manages other bots. Each bot has a home folder with its soul and memory, a Home Thread and an unread count in the sidebar. Turning this off hides them and pauses their routines; nothing is deleted.',
        enabled: 'Bots enabled',
        disabled: 'Bots disabled',
      },
      experimentalClaudeOpenAiChat: {
        label: 'Claude Chat Completions Bridge',
        description: 'Allow Claude Code to use providers that only support OpenAI Chat Completions through SuperOne\'s local protocol proxy.',
        enabled: 'Claude Chat Completions bridge enabled',
        disabled: 'Claude Chat Completions bridge disabled',
      },
      experimentalRemoteNodes: {
        label: 'Remote Nodes',
        description: 'Connect SuperOne to remote execution environments (Linux nodes / labs), pick them in the sidebar, and run agent sessions on that machine. Experimental — install, pairing, and harness setup may change.',
        enabled: 'Remote nodes enabled',
        disabled: 'Remote nodes disabled',
      },
      experimentalMesh: {
        label: 'Device Mesh',
        description: 'Join a mesh with your other devices and open the Devices settings. Off by default. Behavior may change.',
        enabled: 'Device mesh enabled',
        disabled: 'Device mesh disabled',
      },
      experimentalJev: {
        label: 'Fast Inner Loop',
        description: 'Let a System One decision model run multi-step browser, desktop and device tasks. Visible UI text is sent to that model\'s provider.',
        provider: {
          label: 'Decision Model Provider',
          description: 'Which provider answers each step. Add a key and enable a decision model in Providers. The loop is calibrated for Jev 1.13; other models run on the same thresholds.',
          auto: 'No Decision Model Enabled',
        },
      },
      autoExpandFileDiffs: {
        label: 'Auto-Expand File Diffs',
        description: 'Automatically expand Edit, Write, and FileChange tools while streaming. When off, only the header with line counts is shown until you expand.',
      },
      editor: 'Editor',
      editorVimMode: {
        label: 'Vim Mode',
        description: 'Enable modal Vim navigation, search (/ and ?), and Ex commands (:w, :s) in the code editor.',
        enabled: 'Vim mode enabled',
        disabled: 'Vim mode disabled',
      },
      editorRelativeLineNumbers: {
        label: 'Relative Line Numbers',
        description: 'Show relative distances in the gutter while keeping the current line number absolute. Also toggleable via :set rnu / :set nornu in Vim mode.',
        enabled: 'Relative line numbers enabled',
        disabled: 'Relative line numbers disabled',
      },
      autoExpandReasoning: {
        label: 'Auto-Expand Reasoning',
        description: 'Open reasoning blocks while they stream. When off, they stay collapsed until you expand them.',
      },
      detailChatMode: {
        label: 'Detail Mode',
        description: 'Show the full process for each completed turn (tools, reasoning, intermediate steps). When off, only the final conclusion is shown and the process is collapsed under a disclosure.',
      },
      sessionContinuationHint: {
        label: 'Suggest Continuing Long Sessions',
        description: 'When a long session’s prompt cache has expired, offer to continue in a new session that mentions it instead of re-caching the whole context.',
      },
      sessionContinuationThreshold: {
        label: 'Long Session Threshold',
        description: 'Context size at which a session counts as long.',
      },
      crispText: {
        label: 'Crisp Text',
        description: 'Use grayscale font smoothing so text renders thinner and sharper. macOS only.',
      },
      liquidGlass: {
        label: 'Glass Theme',
        description: 'Make window surfaces translucent to reveal the native system glass material. macOS and Windows 11.',
      },
      language: {
        label: 'Language',
        description: 'Interface language for SuperOne. Takes effect immediately.',
        system: 'Follow System',
        english: 'English',
        chinese: '中文',
        updated: 'Language updated',
      },
      appIcon: {
        label: 'App Icon',
        description: 'Use a custom icon for the Dock and taskbar. The icon shown in Launchpad updates after a restart.',
        choose: 'Choose…',
        reset: 'Reset to Default',
        updated: 'App icon updated',
        resetDone: 'App icon reset to default',
      },
      checkUpdates: {
        label: 'Check for Updates',
        description: 'SuperOne checks once on launch. Currently on v{{version}}.',
        action: 'Check Now',
        failed: 'Update check failed',
      },
      alphaBuild: {
        label: 'SuperOne Alpha',
        description:
          'Alpha ships new features first and installs alongside this app with its own data.',
        action: 'Download',
      },
    },
    preferences: {
      title: 'Preferences',
      claudeSubtitle: 'Configure Claude Code behavior',
      codexSubtitle: 'Configure Codex defaults for new sessions',
      nodeLoadFailed: 'Could not read this node’s defaults. Nothing here is saved until they load.',
      import: {
        section: 'Migration',
        label: 'Import from Other Agents',
        description: 'Detect and import AGENTS.md, MCP servers, skills, and more from other AI agents.',
        detect: 'Detect',
        detecting: 'Detecting…',
        none: 'No importable configuration found',
        dialogTitle: 'Import Agent Configuration',
        dialogDescription: 'Found {{count}} item(s) to import into Codex.',
        confirm: 'Import',
        importing: 'Importing…',
        done: 'Imported {{success}} item(s), {{failure}} failed',
        error: 'Import failed',
      },
      sections: { project: 'Project Settings', user: 'User Settings' },
      dshSubagentModels: {
        section: 'Subagents',
        label: 'Choose Subagent Models',
        description: 'Let the agent pick a model for each subagent it starts. Applies to new sessions.',
        modelsLabel: 'Allowed Models',
        modelsDescription: 'The models the agent may choose from.',
        loading: 'Loading models…',
        empty: 'No DeepSeek models are available. Check the DeepSeek API key.',
        noneSelected: 'Select at least one model, or the agent cannot choose one.',
      },
      projectEmptyCodex: 'Codex has no project-level preferences. Migration and defaults live under User.',
      defaultProvider: {
        label: 'Default Provider',
        description: 'Which API provider new sessions use by default. Switch per chat via /provider.',
        claudeDescription: 'The Claude subscription account or API provider for new Claude Code sessions.',
        codexDescription: 'The ChatGPT account or API provider for new Codex sessions.',
      },
      outputStyle: {
        label: 'Output Style',
        description: 'Controls how Claude formats responses - tone, structure, and level of detail.',
        defaultName: 'Default',
        updated: 'Output style updated',
      },
      permissionMode: {
        label: 'Permission Mode',
        description: 'Default permission mode when starting a new session.',
        updated: 'Default permission mode updated',
      },
      fastMode: {
        label: 'Fast Mode',
        description: 'Use the lower-latency Fast tier for new Codex sessions when the selected model supports it.',
        updated: 'Default Fast mode updated',
      },
      realtimeVoice: {
        label: 'Realtime Voice',
        description: 'Your default Codex account\'s ChatGPT voice, shared with ChatGPT. Used for new Realtime conversations.',
        menuTitle: 'Choose a voice',
        loading: 'Loading voices…',
        loadFailed: 'Voices unavailable',
        updated: 'Realtime voice set to {{voice}}',
        preview: 'Preview {{voice}}',
        stopPreview: 'Stop {{voice}} Preview',
        retry: 'Retry',
        previewUnavailable: 'No preview available for this voice',
        previewFailed: 'Preview could not play. Try again.',
        groups: {
          americanEnglish: 'American English',
          britishEnglish: 'British English',
          brazilianPortuguese: 'Brazilian Portuguese',
          french: 'French',
          german: 'German',
          hindi: 'Hindi',
          japanese: 'Japanese',
          korean: 'Korean',
          mexicanSpanish: 'Mexican Spanish',
          other: 'Other',
        },
      },
      sandbox: {
        label: 'Sandbox',
        description: 'Default sandbox mode when starting a new session.',
        menuTitle: 'Sandbox Mode',
        updated: 'Default sandbox mode updated',
        statusUnsupported: 'Sandbox is not supported on this platform',
        statusReady: 'Sandbox dependencies are ready',
        statusMissing: 'Missing dependencies: {{missing}}',
        statusNotProbed: 'Sandbox dependencies not checked yet',
        installHintTitle: 'Install Command',
        probeNow: 'Check Now',
        reProbe: 'Re-Check',
      },
      defaultModel: {
        label: 'Default Model',
        description: 'Applied to sessions that have not picked a model.',
        claudeDescription: 'Applied to sessions that have not picked a model.',
        codexDescription: 'Applied to new Codex sessions inside SuperOne. This does not modify local Codex settings.',
        loading: 'Loading models...',
        empty: 'No models available',
        emptyNoProject: 'Open a project to load models',
        updated: 'Default model updated',
        systemDefault: 'Using system default model',
        claudeUpdated: 'Default Claude model updated',
        claudeSystemDefault: 'Using system default Claude model',
        codexUpdated: 'Default Codex model updated',
        codexSystemDefault: 'Using system default Codex model',
      },
      effort: {
        label: 'Default Thinking Effort',
        description: 'Applied when the selected default model supports effort selection.',
        chooseModel: 'Choose a default model first',
        unsupported: 'This model does not expose effort options',
        updated: 'Default thinking effort updated',
        systemDefault: 'Using system default thinking effort',
        levels: {
          low: 'Low',
          medium: 'Medium',
          high: 'High',
          xhigh: 'Extra High',
          max: 'Max',
        },
      },
      reasoningEffort: {
        label: 'Default Reasoning Effort',
        description: 'Applied when the selected default model supports reasoning effort selection.',
        updated: 'Default reasoning effort updated',
        systemDefault: 'Using system default reasoning effort',
      },
      askPreviewFormat: {
        label: 'Question Preview Format',
        description: 'Format Claude uses for option previews in the "Ask user a question" tool. HTML renders rich previews; Markdown renders plain text.',
        updated: 'Question preview format updated',
        options: { markdown: 'Markdown', html: 'HTML' },
      },
      askWhenAutoModeCannotCheck: {
        label: 'Ask When Auto Mode Cannot Check',
        description: 'When auto mode\'s safety check is unavailable, for example behind an API gateway that drops it, ask you to approve each action instead of refusing it. An approval covers that action only.',
        on: 'Unchecked actions now ask for approval',
        off: 'Unchecked actions are now refused',
      },
      drawModInterfaces: {
        label: 'Draw Mod Interfaces',
        description: 'Show what Claude Code mods draw: their panes, the band above the composer, and redrawn rows. Their hooks run either way.',
        on: 'Mod interfaces are shown',
        off: 'Mod interfaces are hidden',
      },
      modDevFolders: {
        label: 'Mod Development Folders',
        description: 'Load mods straight from these folders and reload them on save, for building a mod. Claude Code asks once per folder before running it. New sessions pick up a change.',
        add: 'Add Folder',
        remove: 'Remove {{folder}}',
        updated: 'Mod development folders updated',
      },
    },
    usage: {
      title: 'Usage Statistics',
      backfilling: 'Generating statistics from history sessions...',
      loadFailed: 'Could not load usage statistics: {{error}}',
      presets: {
        today: 'Today',
        '7d': 'Last 7 Days',
        '30d': 'Last 30 Days',
        '90d': 'Last 90 Days',
        all: 'All Time',
      },
      harness: {
        all: 'All',
        claude: 'Claude',
        codex: 'Codex',
        grok: 'Grok',
        antigravity: 'Antigravity',
        cursor: 'Cursor',
        opencode: 'OpenCode',
      },
      summary: {
        totalTokens: 'Total Tokens',
        estimatedCost: 'Est. Cost',
        estimatedCostHint: 'Raw API Cost',
        unpricedHint: '{{count}} models lack list prices',
        sessions: 'Sessions',
        messages: 'Messages',
      },
      daily: {
        titleByHarness: 'Daily Usage (by Harness)',
        titleByTokenType: 'Daily Usage (by Token Type)',
        titleToday: "Today's Usage by Model",
        titleHeatmap: 'Activity Heatmap',
        empty: 'No data in the selected range',
      },
      heatmap: {
        less: 'Less',
        more: 'More',
        tokens: 'tokens',
        noActivity: 'No activity',
      },
      tokenTypes: {
        input: 'Input',
        output: 'Output',
        cacheRead: 'Cache Read',
        cacheCreation: 'Cache Creation',
      },
      tooltip: {
        total: 'Total',
        avg: 'avg',
      },
      byModel: {
        title: 'By Model',
        empty: 'No data',
        harness: 'Harness',
        model: 'Model',
        total: 'Total',
        cost: 'Est. Cost',
        unpriced: '—',
        input: 'Input',
        output: 'Output',
        cacheRead: 'Cache Read',
        cacheCreation: 'Cache Creation',
      },
    },
  },
  chat: {
    stopGeneration: 'Stop Generation',
    stoppingGeneration: 'Stopping…',
    interruptFailed: 'Could not confirm the stop. Try again.',
    decisionFailed: 'Could not send your answer. Try again.',
    sessionContinuation: {
      title: 'Hand Off to New Session',
      lead: 'This session has a long context and its cache has expired. Continuing here re-uploads the entire context, which is slow and expensive, and uses up your usage limit faster. Handing off to a new session will:',
      mentionsThis: 'Mention this session automatically, so the agent can access its full context as needed.',
      collaborationKept: 'Work seamlessly with all of this session’s collaborators.',
      approve: 'Approve',
      dismiss: 'Dismiss',
      continuedIn: 'This session continues in a new session.',
      handedOffTo: 'This session is handed off to <session/>.',
      openSuccessor: 'Open',
      handoffBadge: 'Handed off',
      handoffDivider: 'Handed off from',
      handoffDividerUnknown: 'Previous session',
      handoffLoading: 'Loading previous session…',
      handoffLoadError: 'Could not load previous session.',
      handoffEmpty: 'No messages in previous session.',
      handoffRetry: 'Retry',
      mentionUpToTurn: 'Turn {{turn}}',
      mentionUpToHere: 'up to turn',
      mentionUpToTitle: 'References this session up to turn {{turn}}',
      mentionUpToHereTitle: 'References this session up to the selected turn',
    },
    remoteController: {
      badge: 'Started from {{label}}',
      badgeUnknown: 'Started from another device',
      controlling: '{{label}} is controlling this session.',
      controllingUnknown: 'Another computer is controlling this session.',
      controllingPhoneUnknown: 'A phone is controlling this session.',
      disconnect: 'Disconnect',
      disconnectFailed: 'Could not disconnect: {{message}}',
      reconnect: 'Reconnect',
      reconnectFailed: 'Could not reconnect: {{message}}',
      takeOver: 'Take Over',
      takeOverFailed: 'Could not take over: {{message}}',
    },
    runtimeHandoff: {
      waiting: 'The previous agent process is still writing to this session. It continues once that process exits.',
      stop: 'Stop',
      forceQuit: 'Force Quit',
      forceQuitHint: 'Ends that process now. Anything it has not written yet is lost.',
      forceQuitFailed: 'Could not force quit: {{message}}',
    },
    botControl: {
      controlling: '<bot>{{name}}</bot> is currently using this session.',
      takeOver: 'Take over',
      takeOverFailed: 'Could not take over: {{message}}',
    },
    mods: {
      paneClosed: 'This pane is closed.',
      closePane: 'Close Pane',
      clientFault: 'This part of {{plugin}} stopped: {{message}}',
      spinnerWord: 'Working',
      copiedToClipboard: '{{plugin}} copied text to the clipboard',
      drawnBy: 'Drawn by {{plugins}}',
      resultRewritten: 'Rewritten',
      resultRewrittenHint: 'A mod changed this result before Claude read it',
    },
    realtimeVoice: {
      scrollToBottom: 'Scroll to Bottom',
      start: 'Start Voice Conversation',
      stop: 'Stop Voice Conversation',
      muteMicrophone: 'Mute microphone',
      unmuteMicrophone: 'Unmute microphone',
      muteOutput: 'Mute speaker',
      unmuteOutput: 'Unmute speaker',
      pause: 'Pause Voice',
      resume: 'Resume Voice',
      paused: 'Voice paused',
      interrupted: 'Audio interrupted. Tap Play to continue.',
      taskRunning: 'A task is running. Start voice when it finishes.',
      listening: 'Realtime Voice',
      timeline: 'Voice Timeline',
      waiting: 'Listening…',
      connecting: 'Connecting…',
      starting: 'Starting voice session…',
      microphoneMuted: 'Microphone muted',
      returnToVoice: 'Return to Voice Conversation',
      showConversation: 'Show conversation',
      showThread: 'Show {{agent}} thread',
      showTimeline: 'Show voice timeline',
      emptyTimeline: 'No voice transcript in this thread yet.',
      timelineLoadFailed: 'Could not load the voice timeline.',
      offerFailed: 'Could not create the WebRTC offer.',
      connectionTimedOut: 'Realtime voice connection timed out.',
      stopping: 'Hanging up',
      speaking: 'speaking',
      silence: 'Silent for {{duration}}',
      callStartedAt: 'Call started at {{time}}',
      delegation: {
        label: 'Voice Delegation',
        transcript: 'Transcript ({{count}})',
        openThread: 'Open in {{agent}} thread',
        viewPlan: 'View plan',
      },
    },
    compactMode: {
      detail: 'Detail',
      workingFor: 'Working for {{duration}}',
      toolCalls: '{{count}} tool calls',
      filesChanged: '{{count}} files changed',
    },
    placeholder: {
      addInstructions: 'Add instructions...',
      codexPlan: "Let's make a plan! What's in your mind?",
      codexReject: 'Tell Codex what to do differently',
      codexAsk: 'Make a wish, @ for files & mini-apps, / for commands and skills',
      claudePlan: "Let's make a plan! What's in your mind?",
      claudeAsk: 'Make a wish, @ for files, agents & mini-apps, / for commands and skills',
      openCodePlan: "Let's make a plan! What's in your mind?",
      openCodeAsk: 'Make a wish, @ for files & mini-apps, / for commands and skills',
      cursorPlan: "Let's make a plan! What's in your mind?",
      cursorAsk: 'Make a wish, @ for files & mini-apps, / for commands and skills',
      deepseekPlan: "Let's make a plan with DeepSeek! What's in your mind?",
      deepseekAsk: 'Make a wish, @ for files & mini-apps',
      acpPlan: "Let's make a plan with {{agent}}! What's in your mind?",
      acpAsk: 'Make a wish, @ for files & mini-apps, / for slash commands',
      botPlan: 'Plan with {{name}}…',
      botAsk: 'Message {{name}}…',
    },
    acpCommands: {
      clearDesc: 'Clear the conversation and start fresh',
      recapDesc: 'Summarize what happened in this session',
      mcpDesc: 'Show MCP servers for this session',
      workflowsDesc: 'Show workflow runs in this session',
      loading: 'Loading slash commands…',
      updating: 'Updating slash commands…',
      loadingHint: 'Fetching slash commands from the agent',
    },
    goal: {
      label: 'Goal',
      achieved: 'Goal Achieved',
      title: '{{harness}} Goal',
      commandDesc: "Set or clear this session's goal",
      noSession: 'Send a message first to start the session, then come back to set a goal.',
      exitCompose: 'Exit goal mode',
      dismiss: 'Dismiss',
      edit: 'Edit',
      pause: 'Pause',
      resume: 'Resume',
      clear: 'Clear goal',
      lastReason: 'Latest check: {{reason}}',
      objective: {
        argumentHint: '<objective>',
        composePlaceholder: 'Describe the objective {{harness}} should pursue until it is complete…',
      },
      condition: {
        argumentHint: '<condition>',
        composePlaceholder: 'Describe the condition {{harness}} must satisfy before it stops…',
      },
      statuses: {
        active: 'Active',
        paused: 'Paused',
        blocked: 'Blocked',
        usageLimited: 'Usage limited',
        budgetLimited: 'Budget limited',
        complete: 'Complete',
      },
    },
    dropToAttach: 'Drop images or PDFs to attach',
    promptSuggestion: {
      clickToAccept: 'Click',
    },
    nativeInbox: {
      disconnected: 'Agent connection could not be restored. Retry or stop the turn.',
      controlsUnavailable: 'Pending input controls are currently unavailable.',
      title: 'Waiting for OpenCode',
      steer: 'At the next safe point',
      queue: 'After the current turn',
      toSteer: 'Steer at Next Safe Point',
      toQueue: 'Queue After Current Turn',
      cancel: 'Withdraw Pending Input',
      attachments: '{{count}} attachments',
      attachedInput: 'Input with attachments',
      recovering: 'Restoring agent connection (attempt {{attempt}})…',
      failed: 'Could not update pending input. Try again.',
    },
    queuedActions: {
      start: 'Start Queued Messages',
      steer: 'Steer Now',
      steering: 'Steering…',
      edit: 'Edit Queued Message',
      delete: 'Delete Queued Message',
    },
    contextUsage: {
      usedOfMax: '{{used}} / {{max}}',
      percent: '{{percent}}%',
      tokens: '{{count}} tokens',
      exceeds: 'Exceeds the current model limit',
      cost: '${{amount}}',
      free: 'Free',
    },
    send: {
      failed: 'Failed to send message: {{message}}',
      remoteUnavailable:
        'Remote host is offline or reconnecting. Try again in a moment.',
    },
    sendFailure: {
      resend: 'Resend',
      edit: 'Edit',
    },
    interrupted: 'Interrupted · What should I do instead?',
    cursor: {
      apiKeyPrompt: {
        title: 'Cursor API Key required',
        description: 'Add your Cursor User API Key to continue chatting with Cursor.',
        placeholder: 'cursor_…',
        getKey: 'Get API Key',
        save: 'Save',
      },
    },
    permissionModeTitle: 'Permission Mode',
    sessionModeTitle: 'Session Mode',
    sandboxModeTitle: 'Sandbox Mode',
    deepseekPermissionPresets: {
      readOnly: {
        label: 'Read-only',
        description: 'No writes anywhere. Reading and searching stay free.',
      },
      workspaceWrite: {
        label: 'Workspace write',
        description: 'Writes only inside this project and the temp folders, and asks first.',
      },
      fullAccess: {
        label: 'Full access',
        description: 'No sandbox and no questions. Anything the shell reaches is writable.',
      },
    },
    permissionModes: {
      default: { label: 'Normal', description: 'Prompts for dangerous operations' },
      acceptEdits: { label: 'Accept Edits', description: 'Auto-accept file edit operations' },
      auto: { label: 'Auto', description: 'Model classifier decides each permission' },
      plan: { label: 'Plan Mode', description: 'Planning only, no actual execution' },
      dontAsk: { label: "Don't Ask", description: 'Deny anything not pre-approved' },
      bypassPermissions: { label: 'Bypass', description: 'Bypass all permission checks' },
    },
    acpPermissionModes: {
      title: 'Permission Modes',
      subtitle: 'How often Grok asks before tools run',
      ask: {
        label: 'Ask',
        description: 'Prompts for edits and shell commands',
      },
      plan: {
        label: 'Plan',
        description: 'Research and draft a plan; edits limited until you approve',
      },
      acceptEdits: {
        label: 'Accept Edits',
        description: 'Auto-accept file edit operations',
      },
      auto: {
        label: 'Auto',
        description: 'Classifier allows routine work; blocks fail closed without a prompt',
      },
      antigravityAuto: {
        label: 'Auto',
        description: 'Auto-approve edits and safe commands; prompt on irreversible actions',
      },
      antigravityBypass: {
        label: 'Bypass',
        description: 'Bypass all permission checks',
      },
      alwaysApprove: {
        label: 'Always Approve',
        description: 'Skip ordinary prompts; deny rules still apply',
      },
      autoFailClosedToast: 'Grok Auto under SuperOne will deny classifier blocks without asking. Stay on Ask if you want a prompt.',
      contextWindowLabel: 'Context window',
      contextWindowPreserve: 'Keep current',
    },
    cursorPermissionModes: {
      agent: {
        label: 'Agent',
        description: 'Auto-review allows or blocks tool calls (no interactive prompts)',
      },
      plan: {
        label: 'Plan',
        description: 'Planning only, no execution',
      },
      fullAccess: {
        label: 'Full Access',
        description: 'Run tools without auto-review',
      },
    },
    sandboxModes: {
      off: { label: 'Sandbox Off', description: 'No execution isolation' },
      on: { label: 'Sandbox', description: 'Commands run in sandboxed environment' },
      auto: { label: 'Sandbox Auto', description: 'Sandbox with auto-allow Bash' },
    },
    sandboxUnsupportedTooltip: 'Sandbox is not supported on this platform',
    sandboxConditionalNotReady: 'Enable sandbox in Settings first',
    suggestions: {
      openProject: 'Open a project to get started',
      addProject: 'Add Project',
      poweredBy: 'Powered by',
      selectProject: 'Select Project',
      noProjects: 'No projects on this host',
      others: 'Others',
      acpLabel: 'ACP agents',
      selectAgent: 'Agent',
      agentNotInstalled: 'Not installed',
      agentInstallHint: 'Install this CLI on your machine, then restart SuperOne.',
      noHarnessEnabled: 'No harness enabled yet',
      enableHarnesses: 'Enable in Settings',
    },
    additionalDirs: {
      label: 'Additional folder',
      scopes: {
        workspace: 'Workspace Folders',
        user: 'User Settings',
        project: 'Project Settings',
        session: 'Session Settings',
      },
    },
    dirManager: {
      project: 'Project',
      projectHint: 'Every session in this project',
      session: 'Session',
      sessionHint: 'This session only',
      empty: 'No folders',
      unsupported: '{{harness}} reads only the project folder',
    },
    plan: {
      review: 'Review',
      requestedPermissions: 'Requested permissions',
      approve: 'Approve',
      approveAccept: 'Approve & Accept Edits',
      approveAuto: 'Approve & Auto',
      reject: 'Reject',
      feedbackPlaceholder: 'Reject feedback (optional, Enter to submit)',
      feedbackPlaceholderBoth: 'Overall feedback (optional — sent on approve or reject)',
      commentHint: 'Select text to add a sticky comment',
      emptyPlan: 'No plan content to review.',
      comments: 'Comments',
      commentOn: 'Comment on {{range}}',
      addComment: 'Add comment',
      commentPlaceholder: 'Add a comment...',
      saveComment: 'Save',
      cancelComment: 'Cancel',
      removeComment: 'Delete',
      editComment: 'Edit',
      switchTo: 'Switch to',
      acceptEdits: 'Accept Edits',
      auto: 'Auto',
      afterApproval: 'after approval',
      label: 'Plan',
      approved: 'Approved',
      rejected: 'Rejected',
      planApproved: 'Plan Approved',
      planRejected: 'Plan Rejected',
    },
    rewind: {
      title: 'Rewind',
      confirmDescription: 'Confirm you want to restore to the point before you sent this message.',
      cannotRestore: 'Cannot restore to this checkpoint.',
      previewFailed: 'Preview failed',
      codeAlreadyRestored: 'Code already restored.',
      changes: 'Changes: <green>+{{ins}}</green> <red>-{{del}}</red> in <file>{{file}}</file>',
      andOtherFiles_one: ' and {{count}} other file',
      andOtherFiles_other: ' and {{count}} other files',
      noEffectNote: 'Rewinding does not affect files edited manually or via bash.',
      restoring: 'Restoring...',
      options: {
        codeAndChat: 'Restore code and conversation',
        conversation: 'Restore conversation',
        code: 'Restore code',
        cancel: 'Never mind',
      },
      toast: {
        codeAndChat: 'Code & conversation restored',
        conversation: 'Conversation restored',
        code: 'Code restored',
      },
    },
    scrollIndicator: {
      compactTitle: 'Context compaction point',
      compactExpandedDesc: 'Earlier conversation above is expanded. Click to collapse.',
      compactCollapsedDesc: 'Earlier conversation above is compacted. Click to expand.',
      expandTooltip: 'Expand earlier conversation',
      collapseTooltip: 'Collapse earlier conversation',
    },
    turnMeta: {
      summaryLabel: 'Summary:',
      recapLabel: 'Recap:',
      generatingRecap: 'Generating recap…',
    },
    modelChange: 'Model changed from <from/> to <to/>',
    modelFallback: {
      title: 'Model Fallback',
      switchedTo: 'Switched to {{model}}',
      switched: 'Switched model',
      localOnly: 'This response came from {{model}}',
      localBadge: 'Fallback · {{model}}',
      localBadgeGeneric: 'Local fallback',
      localBody: 'Only this response used a fallback model ({{reason}}). Your session model is unchanged.',
      declined: '{{model}} declined',
      declinedNoModel: 'The model declined',
      noFallback: 'no fallback available',
      declinedBody: 'No fallback model was available.',
      declinedBodyWithReason: 'No fallback model was available ({{reason}}).',
      reason: {
        overloaded: 'primary model overloaded',
        server_error: 'a server error',
        model_not_found: 'model unavailable',
        permission_denied: 'access denied',
        model_blocked: 'model unavailable',
        last_resort: 'no preferred model available',
        refusal: 'primary model declined',
      },
    },
    pasteChip: {
      title_one: 'Pasted text · {{count}} line',
      title_other: 'Pasted text · {{count}} lines',
      unsaved: '(unsaved)',
      view: 'View Full Text',
      viewEdit: 'View & Edit',
      copy: 'Copy',
    },
    attachmentChip: {
      open: 'Open Preview',
      edit: 'Edit Image',
    },
    attachmentOriginal: {
      stageFailed: 'Could not attach {{name}}: its full-size original could not be kept.',
      uploading: 'Uploading full-size image to the remote node… {{percent}}%',
      failed: 'The full-size image did not reach the remote node.',
      retry: 'Retry Upload',
      failedReattach: 'The full-size image did not reach the remote node. Remove it and attach it again.',
      waiting: 'Waiting for uploads to the remote node',
    },
    remoteFile: {
      stageFailed: 'Could not send {{name}} to the remote node.',
      folderUnsupported: 'Folders cannot be sent to a remote node yet. Compress {{name}} and drop the archive instead.',
      confirmLarge: 'Upload {{name}} ({{size}}) to the remote node? The message waits until the upload finishes.',
      uploading: 'Uploading to the remote node… {{percent}}%',
      failed: 'The file did not reach the remote node. Click to retry.',
      failedReattach: 'The file did not reach the remote node. Remove it and add it again.',
    },
    userSelectionChip: {
      title_one: '{{count}} quote',
      title_other: '{{count}} quotes',
      popoverTitle_one: 'Quoted selection',
      popoverTitle_other: '{{count}} quoted selections',
    },
    selectionMenu: {
      copy: 'Copy',
      addToChat: 'Add to Chat',
      askInSideChat: 'Ask in Side Chat',
      addComment: 'Add Comment',
    },
    replyComments: {
      count_one: '{{count}} comment',
      count_other: '{{count}} comments',
    },
    messageMenu: {
      copy: 'Copy',
      copied: 'Copied',
      copyFailed: 'Copy failed',
      speak: 'Read aloud',
      stopSpeaking: 'Stop reading',
      pauseSpeaking: 'Pause',
      resumeSpeaking: 'Resume',
      playSaved: 'Play Saved',
      speakFailed: 'Could not read this reply',
      speakTruncated: 'Reading the first part of this reply',
    },
    transcriptWindow: {
      earlierPart: 'Earlier part of this message',
      omitted: 'Too large to show here',
      loadingTool: 'Loading tool call…',
      foldLoading_one: 'Loading {{count}} more tool call…',
      foldLoading_other: 'Loading {{count}} more tool calls…',
      foldLoadingSteps: 'Loading more steps…',
      foldFailed: 'Couldn’t load these steps',
      foldRetry: 'Retry',
      loadEarlier: 'Load Earlier',
      loadNewer: 'Load Newer',
      paging: 'Loading history…',
      resyncing: 'Refreshing transcript…',
    },
    systemNotice: {
      details: 'Details', transcript: 'session transcripts', config: 'Claude Code configuration', data: 'session data',
      diskFull: 'the disk is full', quotaFull: 'the disk quota is exhausted', writeFailed: 'a storage write failed',
      storageFailure: 'Could not save {{targets}} because {{reason}}.',
      resumeWarning: 'Resuming affected sessions may omit part of the conversation.',
      storageBadge: 'Storage Warning',
      warningBadge: '{{source}} Warning',
      suggestionBadge: '{{source}} Suggestion',
      noticeBadge: '{{source}} Notice',
    },
    pluginNotice: {
      errorBadge: 'Plugin Error',
    },
    error: {
      detailsToggle: 'Error Details',
      copy: 'Copy',
      copied: 'Copied',
      title: {
        auth: 'Sign-in Expired',
        verificationRequired: 'Verification Required',
        orgNotAllowed: 'Account Not Allowed',
        billing: 'Billing Problem',
        rateLimit: 'Usage Limit Reached',
        overloaded: 'Service Busy',
        modelNotFound: 'Model Unavailable',
        serverError: 'Server Error',
        promptTooLong: 'Conversation Too Long',
        imageError: 'Image Not Accepted',
        maxOutputTokens: 'Reply Cut Off',
        maxTurns: 'Step Limit Reached',
        budgetExhausted: 'Budget Used Up',
        sandboxUnavailable: 'Required Sandbox Unavailable',
        initializationError: 'Session Initialization Failed',
        configInvalid: 'Invalid Configuration File',
        runtimeUpdateRequired: 'Claude Runtime Update Required',
        malformedToolUse: 'Tool Call Kept Failing',
        invalidRequest: 'Request Rejected',
        unknown: 'Request Failed',
      },
      hint: {
        auth: 'The saved credentials were rejected. Sign in again from Settings → Account, then resend this message — nothing is lost.',
        verificationRequired: 'This account still needs verification before Claude will reply. Open the link in the error details, or go to portal.anthropic.com, finish the check, then resend this message — nothing is lost.',
        orgNotAllowed: 'Your organization blocks this account from using the model. Switch accounts, or ask an admin to grant access.',
        billing: 'The account has no available credit, or its payment method needs attention. Sort out billing, then resend.',
        rateLimit: 'You have hit the usage limit for now. Wait for it to reset, or switch to another model in the model picker.',
        overloaded: 'The service is temporarily overloaded. It usually recovers within a few minutes — just resend. Switching models works too.',
        modelNotFound: 'The current provider does not offer this model. Pick a different one in the model picker.',
        serverError: 'Something broke on the server side. Resend in a moment; if it keeps happening, copy the details when reporting it.',
        promptTooLong: 'This turn exceeded the context length the model accepts. Run /compact to shrink it, or switch to a model with a longer context window.',
        imageError: 'One of the attached images could not be processed. Remove or re-export it, then resend.',
        maxOutputTokens: 'The reply hit the output length limit and stopped early. Ask it to continue, or ask for a shorter answer.',
        maxTurns: 'The turn reached its step limit before finishing. Send a follow-up to keep it going.',
        budgetExhausted: 'The turn ran out of its configured budget. Raise the budget, or narrow the task and try again.',
        sandboxUnavailable: 'The required sandbox could not start. Check sandbox support on the host before retrying.',
        initializationError: 'The runtime did not receive initialize first. Restart the session; if it persists, check the SDK and runtime versions.',
        runtimeUpdateRequired: 'Update Claude in Settings → Harnesses, then restart the session. If you configured a custom Claude binary or SDK version, update that override too. The authorization guard stays enabled.',
        configInvalid: 'A configuration file contains invalid JSON. Follow the original recovery instructions in the error details; keep the damaged file until it is recovered.',
        malformedToolUse: 'The model kept producing malformed tool calls and gave up. Rephrase the request, or try another model.',
        invalidRequest: 'The service rejected this request as invalid. The error details below say what it objected to.',
        unknown: 'The turn failed before it finished. See the error details below, or copy them when reporting the problem.',
      },
    },
    scheduledSend: {
      continueOnReset: 'Continue on usage reset?',
      sendAt: 'Send at {{time}}',
      toggle: 'Schedule Send',
      date: 'Date',
      time: 'Time',
      accept: 'Schedule for {{time}}',
      cancel: 'Cancel scheduled send',
      dismiss: 'Dismiss',
      sendNow: 'Send',
      queued: 'Queued: {{message}}',
      hintIdle: 'Queue the composer for later.',
      hintNeedsDraft: 'Type the message you want sent later.',
      hintRateLimit: 'Usage reset at: {{time}}',
      explainOffer: 'Send draft text or "{{fallback}}"',
    },
    runningCommand: 'Running /{{command}}…',
    sending: 'Sending…',
    submitting: 'Submitting…',
    creatingSession: 'Creating session…',
    opencode: {
      agent: 'Agent',
      defaultAgent: 'Default',
      noAgents: 'No agents available. Refresh to try again.',
      refreshAgents: 'Refresh Agents',
      loadingAgents: 'Loading agents…',
      agentsRefreshed: 'OpenCode returned {{count}} agents.',
      agentsRefreshFailed: 'Could not refresh OpenCode agents.',
      nativePermissions: 'Permissions follow your OpenCode configuration and the selected agent.',
      modelsRefreshed: 'OpenCode returned {{count}} models.',
      modelsRefreshFailed: 'Could not refresh OpenCode models.',
    },
    turnMarker: {
      error: 'Error',
      reviewStarted: 'Review started',
      reviewComplete: 'Review complete',
      compacted: 'Conversation compacted',
    },
    codex: {
      modelsRefreshed: 'Codex returned {{count}} models.',
      modelsRefreshFailed: 'Could not refresh Codex models.',
      statusRunning: 'Running',
      statusReading: 'Reading',
      statusSearching: 'Searching',
      startingMcpServers: 'Starting MCP servers {{ready}}/{{total}}',
      mcpNeedsReauth: 'MCP server {{name}} needs re-authentication',
      mcpSignIn: 'Sign in to {{name}}',
      mcpStartupFailed: 'MCP server {{name}} failed to start',
      mcpReauthenticating: 'Waiting for authorization…',
      mcpReauthBadge: 'MCP Sign-in Required',
      mcpFailedBadge: 'MCP Startup Failed',
      mcpReauthSuccess: 'Re-authenticated {{name}}',
      mcpReauthFailed: 'Re-authentication failed for {{name}}',
      runningInline: 'Running…',
      waitingForWithElapsed: 'Waiting for {{name}} for {{elapsed}}s...',
      exploringCode: 'Exploring code',
      exploreCode: 'Explore Code',
      codeExplored: 'Explored',
      modelFallback: 'Codex model',
      permissionPreset: 'Permission Preset',
    },
    image: {
      copyImage: 'Copy Image',
      copyPrompt: 'Copy Prompt',
      copySource: 'Copy Source',
      openFolder: 'Open Folder',
      addToChat: 'Add to Chat',
      download: 'Download',
      saveAs: 'Save As',
      copied: 'Image copied to clipboard',
      promptCopied: 'Prompt copied to clipboard',
      sourceCopied: 'SVG source copied to clipboard',
      copyFailed: 'Copy failed: {{error}}',
      downloaded: 'Image saved to {{path}}',
      downloadFailed: 'Download failed: {{error}}',
      savedAs: 'Saved to {{path}}',
      saveAsFailed: 'Save failed: {{error}}',
      generatedIn: 'Generated in {{duration}}',
      noMetadata: 'No metadata available.',
      prompt: 'Prompt',
      warnings: 'Warnings',
      paramProvider: 'Provider',
      paramModel: 'Model',
      paramSize: 'Size',
      paramAspectRatio: 'Aspect ratio',
      paramReferenceImages: 'Reference images',
      edit: 'Edit Image',
      compare: 'Compare with Source',
      compareSource: 'Source',
      compareResult: 'Result',
    },
    imageEditor: {
      edit: 'Edit Image',
      exitEdit: 'Exit',
      select: 'Select & Move',
      pen: 'Pen',
      rect: 'Rectangle',
      ellipse: 'Ellipse',
      line: 'Line',
      arrow: 'Arrow',
      text: 'Add Text',
      textPlaceholder: 'Type text…',
      marker: 'Step Marker',
      mosaic: 'Redact / Mosaic',
      strokeWidth: 'Thickness',
      color: 'Color',
      customColor: 'Custom Color',
      undo: 'Undo',
      redo: 'Redo',
      clearAll: 'Clear All Annotations',
      save: 'Save',
      saveAs: 'Save As',
      addToChat: 'Add to Chat',
      recognizingText: 'Recognizing text…',
      recognizeText: 'Recognize Text',
      recognizedCount: 'Recognized {{count}} text regions (click dashed boxes to redact)',
      noTextRecognized: 'No text detected — drag to redact manually',
      redactAllText: 'Redact All Text',
      toggleOcrBoxes: 'Show/Hide Detected Text',
      savedAttachment: 'Replaced attachment with annotated image',
      savedFile: 'Saved annotated image',
      savedAs: 'Saved to {{path}}',
      saveFailed: 'Save failed: {{error}}',
      addedToChat: 'Added to chat',
    },
    imageAiEditor: {
      editWithAi: 'Edit with AI',
      toolSelect: 'Mark Target',
      toolBrush: 'Mask Brush',
      toolEraser: 'Mask Eraser',
      brushSize: 'Brush Size',
      layers: 'Layers',
      showLayer: 'Show Layer',
      hideLayer: 'Hide Layer',
      markLayer: 'Mark as Target',
      layerEmpty: 'This layer draws nothing.',
      close: 'Close',
      loading: 'Loading image…',
      loadFailed: 'Could not load this image.',
      namePlaceholder: 'Name this target',
      notePlaceholder: 'Describe changes for the selected area',
      notePlaceholderNamed: 'Describe changes for {{name}}',
      actionDescribe: 'Describe Changes',
      actionColor: 'Change Color',
      actionExtract: 'Extract Element',
      actionDelete: 'Remove from Image',
      discardTarget: 'Discard Target',
      editTarget: 'Edit Target',
      colorValue: 'Color Value',
      transformMoved: 'Moved',
      resetTransform: 'Reset Position and Size',
      done: 'Done',
      cancelAdjust: 'Undo Adjustment',
      instructionPlaceholder: 'What should change?',
      removeBackground: 'Remove Background',
      attachGuide: 'Attach Guide',
      sentToAgent: 'Added the edit request to the chat input.',
      changeMove: 'Move {{name}}',
      changeResize: 'Resize {{name}}',
      changeRotate: 'Rotate {{name}}',
      changeTransform: 'Transform {{name}}',
      changeRecolor: 'Recolor {{name}}',
      changeDescribe: 'Edit {{name}}',
      changeRemove: 'Remove {{name}}',
      changeExtract: 'Extract {{name}}',
      changeMask: 'Masked Area',
      unnamedTarget: 'Target {{number}}',
      handoffFailed: 'Could not hand over the edit: {{error}}',
      noChatInput: 'Open a session first to send the edit request.',
      noSession: 'Open a session first to generate the edit.',
    },
    worktree: {
      searchBranchesPlaceholder: 'Search branches…',
      searchPlaceholder: 'Search worktrees…',
      existingHeading: 'Existing worktrees',
      createFromHeading: 'Create new worktree from',
      attachToHeading: 'Attach to',
      detachAtHeading: 'Detach at',
      modeBranch: 'New branch',
      modeAttach: 'Attach',
      modeDetach: 'Detach',
      baseBranchLabel: 'Base branch',
      branchNameLabel: 'New branch name',
      branchNamePlaceholder: 'e.g. fix/login-bug',
      branchExists: 'Branch {{name}} already exists',
      switchToAttach: 'Switch to Attach',
      attachUnavailableMain: 'Already checked out in main repo',
      attachUnavailableOther: 'Already checked out in another worktree',
      attachInfo: 'Worktree will check out {{branch}}. Continue work on this existing branch in an isolated directory.',
      detachInfo: 'Worktree will detach at {{branch}} ({{hash}}). No branch is created.',
      lazyHint: 'Worktree will be created on next message',
      detachedLabel: 'Detached',
      attachedLabel: 'attached',
      fromLabel: 'from {{branch}}',
      filesCount_one: '{{count}} file',
      filesCount_other: '{{count}} files',
      uncommittedStat: 'uncommitted: <stat></stat>',
      cleanLabel: 'clean',
      titleActiveBranch: 'Worktree {{name}}',
      titleActiveDetached: 'Worktree {{hash}}',
      titleCreateFrom: 'Create worktree from {{base}}',
      titleAttachTo: 'Attach worktree to {{base}}',
      titleCreateBranch: 'Create worktree branch {{name}}',
      carryLocalChanges: 'Carry local changes',
      noMatches: 'No matches',
      createFromLabel: 'Create worktree from:',
      triggerCreateFrom: 'Create worktree from <branch></branch> {{base}}',
      triggerAttachTo: 'Attach worktree to <branch></branch> {{base}}',
      triggerCreateBranch: 'Create worktree branch <branch></branch> {{name}}',
      triggerActiveBranch: 'Worktree <branch></branch> {{name}}',
      triggerActiveDetached: 'Worktree <commit></commit>{{hash}}',
      forkHeading: 'Fork to new worktree',
      forkInfo: 'Fork this conversation into an independent session running in a new worktree.',
      forkIncludesChanges: 'Carry local changes',
      forkButton: 'Fork session',
      handoffHeading: 'Hand off changes to main checkout',
      handoffInfo: "Copy this worktree's changes into the main checkout.",
      handoffCarries: 'Will carry',
      handoffButton: 'Hand off',
      handoffSuccess: 'Changes handed off to main checkout',
      handoffErrorNoChanges: 'Nothing to hand off',
      handoffErrorLocalDirty: 'The main checkout has uncommitted changes — commit or stash them first',
      handoffErrorConflict: 'Changes conflict with the main checkout — nothing was handed off',
      handoffErrorNotWorktree: 'Not running in a worktree',
      handoffErrorGeneric: 'Handoff failed',
      assignHeading: 'Assign to a branch',
      assignInfo: "Name this detached worktree's commits as a branch — it stays here, ready to commit and push.",
      assignPlaceholder: 'e.g. feat/login',
      assignButton: 'Assign branch',
      assignSuccess: 'Worktree assigned to {{name}}',
      assignErrorExists: 'Branch {{name}} already exists',
      assignErrorCheckedOut: 'Branch {{name}} is checked out in another worktree',
      assignErrorGeneric: 'Could not assign branch',
      environment: 'Environment',
      cloneHere: 'Clone Here',
      needsUpgrade: 'Needs Upgrade',
      offline: 'Offline',
      notAGitRepo: 'Not a Git Repository',
      noOrigin: 'No Origin',
      checkoutMissing: 'This environment has no checkout of this repository.',
      checkoutHeading: 'Checkout',
      localCheckout: 'Local Checkout',
      modeLocal: 'Local',
      noneYet: 'None Yet',
    },
    git: {
      init: 'Init Git',
      initHint: 'Initialize a new git repository in this folder',
      initSuccess: 'Git repository initialized',
      initFailed: 'Git init failed: {{error}}',
      unavailable: 'Git Unavailable',
      unavailableHint: 'Git could not read this folder — click to retry.\n{{error}}',
      fetch: 'Fetch',
      fetching: 'Fetching...',
      fetchFailed: 'Fetch failed: {{error}}',
      tracking: 'Remote-Tracking',
      noBranches: 'No Branches Found',
      searchBranches: 'Search or create branch…',
      createBranch: 'Create branch: {{name}}',
      localBranches: '{{environment}} · Local Branches',
      sourceCheckoutFrom: 'Check Out Branch from <source></source>',
      sourceHeader: 'Check Out from <source></source>',
      sourceGroupNodes: 'Environments',
      sourceGroupRemotes: 'Git Remotes',
      sourceGroupGitHub: 'GitHub',
      syncSection: 'Sync Branches',
      syncSearch: 'Search branches to sync…',
      syncBranchDetail: '{{source}} · {{relation}}',
      syncStatusNew: 'new branch',
      syncStatusAhead: 'ahead',
      syncStatusAheadCount_one: '{{count}} commit ahead',
      syncStatusAheadCount_other: '{{count}} commits ahead',
      syncStatusBehind: 'behind',
      syncStatusBehindCount_one: '{{count}} commit behind',
      syncStatusBehindCount_other: '{{count}} commits behind',
      syncStatusDiverged: 'diverged',
      syncStatusUpdate: 'not compared yet',
      syncCreateBranch: 'Create Branch',
      syncFastForward: 'Fast-forward',
      syncFastForwardHint: 'Move this branch forward to that tip.',
      syncCatchUp: 'Catch Up',
      syncCatchUpHint: 'Move their branch forward to this tip.',
      syncMoving: 'Syncing {{branch}}…',
      syncFastForwarded: 'Fast-forwarded {{branch}} from {{source}}',
      syncCaughtUp: 'Caught {{branch}} up on {{source}}',
      syncMoveRefused: '{{branch}} is no longer a fast-forward',
      sourcePullRequests: 'Pull Requests',
      sourceOffline: 'Offline',
      sourceNeedsUpgrade: 'Update this environment to check out from it',
      sourceGhUnavailable: 'Run gh auth login to list pull requests',
      sourceSearchBranches: 'Search branches on {{source}}…',
      sourceSearchPulls: 'Search pull requests…',
      sourceLoading: 'Loading branches…',
      sourceFetching: 'Fetching {{source}}…',
      sourceEmpty: 'No branches',
      sourceEmptyPulls: 'No open pull requests',
      sourceUnsupported: 'This environment is too old to check out from. Update it first.',
      sourceUnavailable: '{{source}} is not reachable',
      sourceListFailed: 'Could not list branches',
      sourceRetry: 'Retry',
      relationNew: 'New',
      relationSame: 'Up to Date',
      relationBehind: '↓{{count}}',
      relationUpdate: 'Update',
      relationAhead: 'Local Ahead',
      relationDiverged: 'Diverged',
      sourceCheckedOut: 'checked out',
      sourceFork: 'fork',
      sourceLocalName: 'Local branch name',
      sourceCarry: 'Include uncommitted changes as a WIP commit',
      sourceLocalDirtyHint: 'This checkout has uncommitted changes. They move with the checkout; on a conflict it does not switch.',
      sourceCreateAndCheckOut: 'Create and Check Out',
      sourceSyncAndCheckOut: 'Sync and Check Out',
      sourceCheckOut: 'Check Out',
      sourceSyncOnly: 'Sync Only',
      sourceCreateOnly: 'Create Only',
      sourceRunning: 'Checking out {{branch}} from {{source}}…',
      sourceDiverged: 'Local {{branch}} has commits {{source}} does not.',
      sourceOverwrite: 'Overwrite and Keep Backup',
      sourceSaveAs: 'Save As',
      sourceSynced: 'Synced {{branch}} from {{source}}',
      sourceUnchanged: '{{branch}} is already up to date',
      sourceCheckedOutToast: 'Checked out {{branch}} from {{source}}',
      sourceBackup: 'The previous tip is kept as {{branch}}',
      sourceQuickSync: 'Sync from {{source}}',
      sourceErrorExists: 'Branch {{branch}} already exists',
      sourceErrorConflict: 'Uncommitted changes in the checked-out {{branch}} would be overwritten',
      sourceErrorDetached: 'The source checkout is not on a branch',
      sourceErrorNoCommits: 'The source branch has no commits yet',
      sourceErrorGeneric: 'Check out failed',
      progressBundling: 'Packing the branch…',
      progressDownloading: 'Downloading {{done}} / {{total}}',
      progressUploading: 'Uploading {{done}} / {{total}}',
      progressFetching: 'Fetching…',
      progressApplying: 'Applying…',
      sourceCancelled: 'Cancelled. Nothing was changed.',
      sourceFetchedAt: 'Fetched {{age}} ago',
      sourceFetchedNow: 'Fetched just now',
      sourceRefresh: 'Fetch Again',
      sourceFetchFailed: 'Could not fetch {{source}}',
      remoteRef: 'Remote',
      uninitialized: 'Git Not Initialized',
      initOn: 'Initialize Git on {{environment}}',
    },
    botNotice: {
      learned: 'Memory Updated:',
      tools: {
        title: 'Tools reloaded',
        added: 'added {{names}}',
        failed: 'failed: {{items}}',
        mode: {
          instant: 'instant',
          live: 'live',
          nextTurn: 'next turn',
          rebuild: 'session rebuilt',
        },
      },
      notify: {
        title: 'Needs you',
        notSent: 'Only shown here: notifications are off or the bot asked too often.',
      },
      result: {
        completed: 'Done',
        error: 'Failed',
        open: 'Open run',
      },
      heartbeat: {
        quiet: 'nothing to report',
        ran: 'ran in this thread',
      },
      voice: {
        title: 'Voice Call',
        live: 'In Call',
        durationLabel: 'Voice Call',
        open: 'View Transcript',
        emptyThread: 'No session activity recorded.',
      },
      changes: {
        added: 'new',
        updated: 'updated',
        deprecated: 'deprecated',
        removed: 'removed',
      },
    },
    permission: {
      bot: {
        createTitle: 'Create Bot',
        updateTitle: 'Update Bot',
        deleteTitle: 'Delete {{count}} Bot(s)',
        runtime: 'How it runs',
        harnessDefault: 'Harness default',
        bypassWarning: '— no prompts on this machine, with your credentials',
        noProjects: 'None',
        computer: {
          host: 'This machine',
          sandbox: 'Sandbox',
          sandboxGui: 'Sandbox (GUI)',
          remote: 'Remote host',
          comingSoon: 'Coming soon',
        },
        emojiLabel: 'Emoji',
        emojiPlaceholder: 'Emoji',
        editAvatar: 'Edit avatar',
        namePlaceholder: 'Bot name',
        descriptionPlaceholder: 'What this bot is for',
        computerLocked: 'The main bot always runs on this machine.',
        computerOffline: 'Offline',
        computerConnected: 'Connected',
        addProject: 'Add project',
        removeProject: 'Remove project',
        pickKnownProject: 'Pick known project',
        browseFolder: 'Browse…',
        projectPathPlaceholder: '/path/to/repo',
        projectRemotePlaceholder: 'git@github.com:org/repo.git',
        soulPlaceholder: 'Instructions and personality for SOUL.md…',
        widening: {
          projects: 'This bot gets checkouts of a project it could not reach before.',
          computer: 'This bot runs on a different computer.',
          permissionMode: 'This bot asks for approval less often than before.',
          sandboxMode: 'This bot no longer runs its commands in a sandbox.',
        },
        fields: {
          name: 'Name',
          description: 'Description',
          avatar: 'Avatar',
          harnessId: 'Agent',
          model: 'Model',
          effort: 'Effort',
          permissionMode: 'Permissions',
          sandboxMode: 'Sandbox',
          decisionModel: 'System One Model',
          options: 'Options',
          computer: 'Computer',
          projects: 'Projects',
          soul: 'Soul',
        },
        modes: {
          default: 'Ask before acting',
          acceptEdits: 'Accept edits',
          bypassPermissions: 'Bypass permissions',
          plan: 'Plan only',
          dontAsk: 'Don\'t ask',
          auto: 'Auto',
          agent: 'Agent',
        },
      },
      sandboxNetwork: 'Sandbox Network',
      allowSandboxNetwork: 'Allow Sandbox Network Access',
      sandboxOverride: 'Sandbox Override',
      networkAccess: 'Network Access',
      meshConfirm: 'Confirm for another device?',
      blockedPath: 'Blocked path: {{path}}',
      inputHeading: 'Input',
      suggestionsHeading: 'Suggestions',
      details: {
        action: 'Permission',
        resources: 'Requested Scope',
        source: 'Triggering Tool',
        toolInput: 'Tool Arguments',
        metadata: 'Request Metadata',
        save: 'Proposed Saved Scope',
        externalDirectoryHint: 'Access outside the project. This approves the directory boundary; read/edit checks still apply.',
        missingToolInput: 'The tool arguments are not available in this permission request.',
        saveHint: 'A saved approval would cover these patterns. Allow approves this request only.',
      },
      scoped: {
        allowOnce: 'Allow Once',
        remember: 'Remember for This Project',
        rememberTitle: 'Remember Permission in This Project?',
        confirmRemember: 'Confirm & Remember',
        rememberHint: 'Future requests matching these patterns will be allowed in this project, including new sessions and restarts. Configured deny rules still apply.',
        allResourcesHint: 'This allows all resources for {{action}}, not just the current request.',
        technicalDetails: 'Technical Details',
        patterns: 'Requested Scope',
        workingDirectory: 'Working directory: {{path}}',
        titles: {
          externalDirectory: 'Access External Directory {{target}}',
          read: 'Read {{target}}', edit: 'Edit {{target}}', list: 'List {{target}}',
          shell: 'Run Shell Command', glob: 'Glob "{{target}}"', grep: 'Grep "{{target}}"',
          subagent: '{{target}} Subagent', webfetch: 'Fetch {{target}}',
          websearch: 'Search the Web for "{{target}}"', skill: 'Load Skill {{target}}', tool: 'Call Tool {{target}}',
        },
      },
      allow: 'Allow',
      allowForSession: 'Allow for this session',
      decline: 'Decline',
      deny: 'Deny',
      denyReasonPlaceholder: 'Deny reason (optional, Enter to submit)',
      feedbackNewlineHint: 'Newline',
      alwaysAllow: 'Always Allow',
      alwaysAllowDevice: 'Always Allow',
      terminal: {
        run: 'Run in Terminal',
        attach: 'Interact with Running Command',
        close: 'Close Terminal Tab',
        runOn: 'Run in Terminal on {{host}}',
        attachOn: 'Interact with Running Command on {{host}}',
        allowRuleForSession: 'Allow <rule>{{rule}}</rule> for this session',
        alwaysAllowRule: 'Always allow <rule>{{rule}}</rule> in this project',
      },
      openUrl: 'Open in browser',
      copyUrl: 'Copy link',
      reopenUrl: 'Reopen',
      waitingElicitation: 'Waiting for authorization',
      waitingElicitationHint: 'Finish the flow in your browser, then this card will close.',
      sessionCleanupTitle: 'Permanently delete {{count}} session(s)?',
      sessionCleanupEmpty: 'No sessions selected.',
      sessionCleanupDelete: 'Delete',
      sessionCleanupCancel: 'Cancel',
      sessionCleanupUnknownProject: 'Unknown project',
      automationCreateTitle: 'Create automation?',
      automationUpdateTitle: 'Update automation?',
      automationDeleteTitle: 'Permanently delete {{count}} automation(s)?',
      automationEmpty: 'No automations selected.',
      automationFieldName: 'Name',
      automationFieldSchedule: 'Schedule',
      automationFieldBot: 'Bot',
      automationRunTargetHome: 'runs in its Home Thread',
      automationRunTargetIsolated: 'runs in a background session',
      automationFieldAgent: 'Agent',
      automationFieldEnabled: 'Enabled',
      automationFieldPrompt: 'Prompt',
      automationEnabledOn: 'on',
      automationEnabledOff: 'off',
      automationChangeFromTo: '{{from}} → {{to}}',
      launchRuntime: {
        userDefault: 'User default',
        on: 'On',
        off: 'Off',
        fields: {
          ultracode: 'Ultracode',
          fastMode: 'Fast Mode',
          contextWindow: 'Context Window',
          mode: 'Mode',
          agent: 'Agent',
          agentPreset: 'Preset',
          modelParams: 'Model Options',
        },
      },
    },
    inputRequest: {
      originAgent: 'Agent',
      originWidget: 'Widget',
      submitFailed: 'Could not submit. Please try again.',
      tool: { waiting: 'Waiting for input', submitted: 'Input Submitted', cancelled: 'Input Cancelled', closed: 'Input Closed', failed: 'Input Request Failed' },
    },
    schemaForm: {
      submit: 'Submit',
      dismiss: 'Dismiss',
      next: 'Next',
      back: 'Back',
      yes: 'Yes',
      no: 'No',
      progress: 'Step {{current}} of {{total}}',
      hintSelect: 'select',
      hintCancel: 'cancel',
      unsupportedTitle: 'SuperOne can\'t show this form',
      unsupportedBody: '{{requester}} asked for input SuperOne does not support yet. Dismiss it to tell the server the form was not completed.',
      suggestions: 'Suggestions',
      add: 'Add',
      addPlaceholder: 'Type a value and press Enter',
      remove: 'Remove {{name}}',
      noResources: 'Nothing to choose from.',
      addFiles: 'Add files…',
      addDirectory: 'Add folder…',
      preview: 'Preview {{name}}',
      previewLoading: 'Loading preview…',
      previewEmpty: 'This resource is empty.',
      previewBinary: 'Preview unavailable for {{type}}.',
      resourceError: 'Could not open the resource.',
      uriPlaceholder: 'https://… or another URI',
      dateTimePlaceholder: '2026-01-31T09:00:00Z',
      errors: {
        required: 'Required',
        type: 'Enter a valid value',
        minLength: 'Use at least {{limit}} characters',
        maxLength: 'Use at most {{limit}} characters',
        pattern: 'Doesn\'t match the expected format',
        formatEmail: 'Enter an email address',
        formatUri: 'Enter a URI, such as https://example.com',
        formatDate: 'Enter a date as YYYY-MM-DD',
        formatDateTime: 'Enter a date and time with a time zone, such as 2026-01-31T09:00:00Z',
        minimum: 'Must be at least {{limit}}',
        maximum: 'Must be at most {{limit}}',
        integer: 'Must be a whole number',
        minItems: 'Choose at least {{limit}}',
        maxItems: 'Choose at most {{limit}}',
        unique: 'Each value can appear only once',
        option: 'Choose one of the listed options',
      },
    },
    devicePreview: {
      label: 'Device picture in picture',
      expandedLabel: 'Expanded device preview',
      hide: 'Hide device preview',
      expand: 'Expand device preview',
      shrink: 'Shrink device preview',
    },
    computerUsePreview: {
      label: 'Computer Use picture in picture',
      hide: 'Hide Computer Use preview',
      focus: 'Focus controlled window',
    },
    miniAppPreview: {
      label: 'Mini app picture in picture',
      hide: 'Hide mini app preview',
      open: 'Open in Activity panel',
    },
    pictureInPicture: {
      restore: 'Restore picture in picture',
      restoreFailed: 'Failed to restore picture in picture',
    },
    deviceLaunch: {
      badge: 'Device',
      title: 'Let the agent use a device?',
      description: 'The agent can see the screen and tap, type and swipe on the device you pick. It stays connected until you disconnect the preview.',
      collapsed: 'Let the agent use {{device}}?',
      running: 'Running',
      willBoot: 'Will boot',
      busy: 'In use',
      busyWarning: 'This device is bound to another chat. Approving it moves it here.',
      approve: 'Approve',
      deny: 'Deny',
    },
    webmcpTrust: {
      badge: 'Page tools',
      title: 'Trust page tools from {{origin}}?',
      titleChanged: '{{origin}} changed its page tools',
      collapsed: '{{origin}} is waiting for a trust decision',
      description: 'Trusting a site lets the agent use the tools it publishes. Each call is still approved through your normal tool permissions. Everything listed above is written by the site and is not verified by SuperOne.',
      toolsHeading: 'Tools this site publishes',
      toolCount: '{{count}} tools',
      writerCount: '{{count}} change data',
      pageClaimHint: 'Declared by the site — not verified',
      readOnly: 'read-only',
      writes: 'changes data',
      toolChanged: 'changed',
      changedWarning: 'This site re-registered {{tools}} with a different description or input schema. The earlier trust no longer covers it.',
      trustSession: 'Trust in this chat',
      trustAlways: 'Always trust',
      deny: 'Deny',
    },
    computerUseGrant: {
      badge: 'Computer Use',
      title: 'Allow access to {{app}}?',
      description: 'The agent wants to control this app.',
      descriptionFor: '{{name}} wants to control this app. "Always allow" covers {{name}} only.',
      collapsed: 'Allow {{app}}?',
      viaTool: '{{tool}}',
      allowSession: 'Allow this session',
      alwaysAllow: 'Always allow',
      deny: 'Deny',
    },
    videoGenToolBlock: {
      label: 'Video Generated',
      generating: 'Generating video',
      submitted: 'Submitted',
      rendering: 'Rendering…',
      completed: 'Completed',
      failed: 'Failed',
      referenceMaterials: 'Reference Materials',
      firstFrame: 'First frame',
      lastFrame: 'Last frame',
      referenceImages: 'Reference images',
      referenceVideos: 'Reference videos',
      referenceAudio: 'Reference audio',
      reference: 'Reference {{index}}',
      prompt: 'Prompt',
      provider: 'Provider',
      model: 'Model',
      aspectRatio: 'Aspect Ratio',
      resolution: 'Resolution',
      duration: 'Duration',
      fps: 'FPS',
      seed: 'Seed',
      generateAudio: 'Generate Audio',
      watermark: 'Watermark',
      cameraFixed: 'Lock Camera',
      on: 'on',
      off: 'off',
      warnings_one: '{{count}} warning',
      warnings_other: '{{count}} warnings',
    },
    configConfirm: {
      title: 'Confirm Settings Change',
      confirm: 'Confirm & Apply',
      deleteConfirm: 'Delete',
      reject: 'Reject',
      feedbackPlaceholder: 'Feedback (optional)',
      currentValue: 'Current: {{value}}',
      defaultOption: 'Default',
      clearedValue: 'Default',
      emptyValue: 'Not set',
      modelCount: '{{count}} model(s)',
      secretPrivate: 'The agent never sees the full value you enter here.',
      secretBlankCreate: 'Empty: this will be saved without a key.',
      secretBlankUpdate: 'Leave empty to keep the current key.',
    },
    sessionAgentsConfirm: {
      title: 'Request Agents Collaboration',
      subtitle: '{{count}} requested launch(es)',
      defaultProvider: 'Default AI provider',
      workingDirectory: 'Working directory',
      peerProject: 'Peer project',
      workWith: 'Work with:',
      handOffTo: 'Hand off to:',
      handOffHint: 'Takes the task over in its own top-level session — no replies back to this one.',
      remoteMachine: 'Runs on {{machine}}',
      remoteClone: 'Clone {{repository}}',
      remoteCloneInto: 'Clones {{url}} into {{directory}}',
      remoteBranchFrom: 'Works on a new branch from {{ref}}',
      remoteUnseenChanges: 'The agent sees only pushed work: {{commits}} unpushed commit(s) and {{files}} uncommitted file(s) on this machine will not reach it.',
      remoteDefaultModel: "{{machine}}'s default model",
      remoteModel: 'Model {{model}}',
      remoteCatalogUnsupported: '{{machine}} runs an older SuperOne that cannot list its models, so the agent uses the model and AI provider configured there',
      remoteNoModels: '{{machine}} lists no models for this agent, so it uses the model configured there',
      remoteModelsLoading: "Loading {{machine}}'s models…",
      remoteModelsError: "Could not load {{machine}}'s models",
      remoteModelsRetry: 'Retry',
      remoteModelUnavailable: '{{model}} is not available on {{machine}}; the model selected here is used instead.',
      expandTask: 'Show the full task',
      collapseTask: 'Collapse the task',
      hintSwitch: 'switch agent',
      reject: 'Reject',
      approve: 'Approve',
    },
    collaboration: {
      initialTask: 'Agent task',
      taskFrom: 'Task from <title>{{title}}</title>',
      taskTriggeredBy: 'Task triggered by <title>{{title}}</title>',
      fromAgent: 'From agent',
      toAgent: 'To agent',
      taskNotification: 'System wake',
      mailboxReady: 'Inbox has messages',
      expandTask: 'Expand',
      collapseTask: 'Collapse',
    },
    webhook: {
      payloadChip: 'Webhook payload',
      popoverTitle: 'Webhook payload',
      deliveryId: 'Delivery ID',
      receivedAt: 'Received at',
      summary: 'Summary',
      payload: 'Payload',
      emptyPayload: 'No payload body',
    },
    schedules: {
      title: 'Scheduled Wakeups',
      recurring: 'Recurring',
      once: 'Once',
      autonomousLoop: 'Autonomous loop',
    },
    askUser: {
      yourAnswer: 'Your Answer',
      answered: 'Answered',
      otherOption: 'Other...',
      otherLabel: 'Other',
      noteLabel: 'Note',
      selectOptionPreview: 'Select an option to preview',
      noteOptionalPlaceholder: 'Add a note (optional)...',
      submit: 'Submit',
      submitted: 'Submitted',
      hintSwitch: 'switch',
      hintNote: 'note',
      hintSelect: 'select',
      hintDismiss: 'dismiss',
      hintNewline: 'newline',
      dismiss: 'Dismiss',
    },
    filesPreviewer: {
      counter: '{{index}} / {{total}}',
      previous: 'Previous file',
      next: 'Next file',
      fullscreen: 'Open fullscreen',
      close: 'Close',
      loading: 'Loading…',
      missing: 'File not found',
      undecodable: 'Cannot be displayed',
      readFailed: 'Could not read the file',
      unpreviewableBinary: 'Binary file — no preview',
      unpreviewableTooLarge: 'Too large to preview',
      unpreviewableOutside: 'Outside the folders SuperOne can show',
      retry: 'Retry',
      tapToOpen: 'Tap to open',
    },
    toolBlock: {
      bot: {
        listingBots: 'Listing bots…',
        readingBot: 'Reading bot…',
        listBots: 'List Bots',
        readBot: 'Read Bot',
        botsListed: 'Bots Listed',
        botRead: 'Bot Read',
        botCount: '{{count}} bots',
        main: 'main',
        confirmingCreate: 'Waiting for approval to create a bot…',
        confirmingUpdate: 'Waiting for approval to update a bot…',
        createBot: 'Create Bot',
        updateBot: 'Update Bot',
        botCreated: 'Bot Created',
        botUpdated: 'Bot Updated',
        confirmingDelete: 'Waiting for approval to delete bots…',
        deleteBots: 'Delete Bots',
        botsDeleted: 'Bots Deleted',
        reloadingTools: 'Reloading bot tools…',
        reloadTools: 'Reload Tools',
        toolsReloaded: 'Tools Reloaded',
        toolsReloadPending: 'Reload Pending',
        noToolChanges: 'No Tool Changes',
        requestingSecret: 'Waiting for secret entry…',
        requestSecret: 'Request Secret',
        secretSaved: 'Secret Saved',
        secretExists: 'Secret Ready',
        behavior: {
          status: { streaming: 'Checking behaviors…', action: 'Check Behaviors', done: 'Behaviors Checked' },
          logs: { streaming: 'Reading behavior logs…', action: 'Read Behavior Logs', done: 'Behavior Logs Read' },
          test: { streaming: 'Testing behaviors…', action: 'Test Behaviors', done: 'Behaviors Tested' },
          dry_run: { streaming: 'Dry-running behaviors…', action: 'Dry-run Behaviors', done: 'Behaviors Dry-run' },
          commit: { streaming: 'Committing behaviors…', action: 'Commit Behaviors', done: 'Behaviors Committed' },
          deploy: { streaming: 'Deploying behaviors…', action: 'Deploy Behaviors', done: 'Behaviors Deployed' },
          rollback: { streaming: 'Rolling back behaviors…', action: 'Roll Back Behaviors', done: 'Behaviors Rolled Back' },
          set_mode: { streaming: 'Updating behavior mode…', action: 'Update Behavior Mode', done: 'Behavior Mode Updated' },
          passedCount: '{{count}} passed',
          failedCount: '{{failed}}/{{total}} failed',
          logCount: '{{count}} runs',
          pipelineLabel: '{{eventType}} pipeline',
        },
        fields: {
          harness: 'Agent',
          description: 'Description',
          editedByUser: 'Edited by you',
          mode: 'Mode',
          added: 'Added',
          removed: 'Removed',
          servers: 'Servers',
          secretName: 'Key',
        },
      },
      runInBackground: 'Run in Background',
      runInBackgroundShortcut: 'Run in Background (Ctrl+B)',
      backgroundTaskFailed: 'Failed to move task to background',
      nativeCode: {
        applyingPatch: 'Applying patch…',
        applyPatch: 'Apply Patch',
        patchApplied: 'Patch Applied',
        executingCode: 'Executing code…',
        executeCode: 'Execute Code',
        codeExecuted: 'Code Executed',
        fileCount: '{{count}} files',
        oneFile: '1 file',
        source: 'Code',
        output: 'Result',
      },
      enteredPlanMode: 'Entered plan mode',
      readingWidgetGuidelines: 'Reading widget guidelines…',
      readWidgetGuidelines: 'Widget Guidelines Read',
      readingMiniAppGuide: 'Reading mini-app guide',
      readMiniAppGuide: 'Mini-app Guide Read',
      readingMediaGuide: 'Reading media guide',
      readMediaGuide: 'Media Guide Read',
      readingConfig: 'Reading settings',
      readConfig: 'Settings Read',
      readingManual: 'Reading manual',
      readManual: 'Manual Read',
      guideOverview: 'Overview',
      applyingSettings: 'Updating settings',
      appliedSettings: 'Settings Updated',
      updateSettings: 'Update Settings',
      createSettings: 'Create Settings',
      deleteSettings: 'Delete Settings',
      readSettings: 'Read Settings',
      readManualAction: 'Read Manual',
      settingsChangeRejected: 'Settings Change Rejected',
      settingsChangeCancelled: 'Settings Change Dismissed',
      settingsChangeFailed: 'Settings Change Failed',
      settingsChangeCount: '{{count}} changes',
      configCreated: 'Settings Created',
      configUpdated: 'Settings Updated',
      configDeleted: 'Settings Deleted',
      generatingImage: 'Generating image',
      generatedImage: 'Image Generated',
      generateImage: 'Generate Image',
      image: {
        fields: {
          prompt: 'Prompt',
          provider: 'Provider',
          model: 'Model',
          aspectRatio: 'Aspect Ratio',
          size: 'Size',
          referenceImages: 'Reference Images',
          reference: 'Reference {{index}}',
        },
      },
      generatingVideo: 'Generating video',
      generatedVideo: 'Video Generated',
      generateVideo: 'Generate Video',
      listingMediaProviders: 'Listing providers',
      listedMediaProviders: 'Providers Listed',
      listMediaProviders: 'List Providers',
      mediaProvidersMatched: '{{count}} matched',
      listingSpeechProviders: 'Listing speech providers',
      listedSpeechProviders: 'Speech Providers Listed',
      listSpeechProviders: 'List Speech Providers',
      generatingSpeech: 'Generating speech',
      generatedSpeech: 'Speech Generated',
      generateSpeech: 'Generate Speech',
      transcribingSpeech: 'Transcribing audio',
      transcribedSpeech: 'Audio Transcribed',
      transcribeSpeech: 'Transcribe Audio',
      registeringMiniApp: 'Registering mini-app',
      registeredMiniApp: 'Mini-app Registered',
      registerMiniApp: 'Register Mini-app',
      updatingMiniAppTypes: 'Updating types',
      updatedMiniAppTypes: 'Types Updated',
      updateMiniAppTypes: 'Update Types',
      previewingToolUi: 'Rendering tool UI preview',
      previewedToolUi: 'Tool UI Previewed',
      previewToolUi: 'Preview Tool UI',
      reloadingMiniApp: 'Reloading mini-app',
      openingMiniApp: 'Opening mini-app…',
      openMiniApp: 'Open Mini-app',
      openedMiniApp: 'Mini-app Opened',
      reloadedMiniApp: 'Mini-app Reloaded',
      reloadMiniApp: 'Reload Mini-app',
      listingWidgetTemplates: 'Listing widget templates',
      listedWidgetTemplates: 'Widget Templates Listed',
      listWidgetTemplates: 'List Widget Templates',
      checkingVideoStatus: 'Checking video status',
      checkVideoStatus: 'Check Video Status',
      settingUpMiniApp: 'Setting up mini-app',
      setUpMiniApp: 'Mini-app Set Up',
      setupMiniApp: 'Set Up Mini-app',
      setUpMiniAppFailed: 'Mini-app Setup Failed',
      setupFields: {
        directory: 'Directory',
        description: 'Description',
        appId: 'App ID',
      },
      packing: 'Packing…',
      miniAppPacked: 'Mini-app Packed',
      generatingWidget: 'Generating widget…',
      generateWidget: 'Widget Generated',
      layoutControl: layoutControlEn,
      suggestedTask: {
        suggestingTask: 'Suggesting task…',
        suggestTask: 'Suggest Task',
        suggestedTask: 'Suggested Task',
        launch: 'Launch',
        launched: 'Launched',
        dismissed: 'Dismissed',
        desktopOnly: 'Launch it from SuperOne on your computer.',
        unavailable: 'This session cannot launch tasks from here.',
        showPrompt: 'Show Full Prompt',
        hidePrompt: 'Hide Prompt',
        agent: 'Agent',
      },
      collab: {
        requestingCollaboration: 'Requesting collaboration…',
        requestCollaboration: 'Request Collaboration',
        collaborationRequested: 'Collaboration Requested',
        startingCollaborationSession: 'Starting session',
        collaborationSessionStarted: 'Session Started',
        sendingMessage: 'Sending message',
        messageSent: 'Message Sent',
        retrievingMessages: 'Retrieving messages',
        messagesRetrieved: 'Messages Retrieved',
        messageReceived: 'Message Received',
        receivedMessageCount: '{{count}} Messages Retrieved',
        noMessages: 'No Messages',
        detachingSession: 'Detaching session',
        detachSession: 'Detach Session',
        sessionDetached: 'Session Detached',
        agentCount: '{{count}} agents',
        messageCount: '{{count}} messages',
        remainingCount: '{{count}} remaining',
        agentSession: 'Agent session',
        reused: 'reused',
        showFullMessage: 'Show full message',
        showLessMessage: 'Show less',
        fields: {
          name: 'Name',
          model: 'Model',
          effort: 'Effort',
          permission: 'Permission',
          sandbox: 'Sandbox',
          cwd: 'Working dir',
          role: 'Role',
          sessionId: 'Session',
          to: 'To',
          from: 'From',
          message: 'Message',
        },
      },
      // Session archive tools — same casing grammar as collab:
      // streaming = sentence case (+ …); done primary labels = Title Case.
      archive: {
        environmentsListed: 'Environments Listed',
        listingEnvironments: 'Listing environments…',
        listEnvironments: 'List environments',
        environmentCount: '{{count}} environments',
        emptyEnvironments: 'No environments found',
        listingProjects: 'Listing projects…',
        projectsListed: 'Projects Listed',
        listProjects: 'List Projects',
        projectListFailed: 'List Failed',
        projectCount: '{{count}} projects',
        emptyProjects: 'No projects',
        thisProject: 'current',
        missingProject: 'missing',
        openProject: 'Open project',
        listingSessions: 'Listing sessions…',
        sessionsListed: 'Sessions Listed',
        listSessions: 'List Sessions',
        listFailed: 'List Failed',
        searchingSessions: 'Searching sessions…',
        sessionSearch: 'Sessions Searched',
        searchSessions: 'Search Sessions',
        hitsFound: 'Found {{count}} hits',
        noHits: 'No hits',
        searchFailed: 'Search Failed',
        readingSessionMeta: 'Reading session meta…',
        sessionMeta: 'Session Meta Read',
        readSessionMeta: 'Read Session Meta',
        readingUserMessages: 'Reading user messages…',
        userMessages: 'User Messages Read',
        readUserMessages: 'Read User Messages',
        readingAssistantMessages: 'Reading assistant messages…',
        assistantMessages: 'Assistant Messages Read',
        readAssistantMessages: 'Read Assistant Messages',
        readingConversation: 'Reading conversation…',
        conversation: 'Conversation Read',
        readConversation: 'Read Conversation',
        readingToolIndex: 'Reading tool index…',
        toolIndex: 'Tool Index Read',
        readToolIndex: 'Read Tool Index',
        readingToolDetail: 'Reading tool detail…',
        toolDetail: 'Tool Detail Read',
        readToolDetail: 'Read Tool Detail',
        readFailed: 'Read Failed',
        previewingCleanup: 'Previewing cleanup…',
        cleanupPreview: 'Cleanup Previewed',
        hidingSessions: 'Hiding sessions…',
        sessionsHidden: 'Sessions Hidden',
        hideSessions: 'Hide Sessions',
        settlingSessions: 'Settling sessions…',
        sessionsSettled: 'Sessions Settled',
        settleSessions: 'Settle Sessions',
        unsettlingSessions: 'Unsettling sessions…',
        sessionsUnsettled: 'Sessions Unsettled',
        unsettleSessions: 'Unsettle Sessions',
        unhidingSessions: 'Unhiding sessions…',
        sessionsUnhidden: 'Sessions Unhidden',
        unhideSessions: 'Unhide Sessions',
        confirmingDelete: 'Confirming delete…',
        sessionsDeleted: 'Sessions Deleted',
        deleteSessions: 'Delete Sessions',
        sessionsDeletedPartial: 'Partially Deleted',
        deleteCancelled: 'Delete Cancelled',
        deleteRejected: 'Delete Rejected',
        cleanupFailed: 'Cleanup Failed',
        sessionCount: '{{count}} sessions',
        candidateCount: '{{count}} candidates',
        partialDeleteSummary: '{{deleted}} deleted · {{failed}} failed',
        beforeDate: 'before {{date}}',
        thisChat: 'this chat',
        pinned: 'pinned',
        emptySessions: 'No sessions',
        emptyHits: 'No hits',
        openSession: 'Open session',
        deletedSection: 'Deleted',
        failedSection: 'Failed',
        affectedSection: 'Affected',
        candidatesSection: 'Candidates',
        wereCandidatesSection: 'Were candidates',
        skippedPinnedSection: 'Skipped (pinned)',
        pageHint: 'Page · {{hint}}',
        taggingSession: 'Tagging session…',
        sessionTagged: 'Session Tagged',
        tagSession: 'Tag Session',
        tagFailed: 'Tag Failed',
        fields: {
          title: 'Title',
          harness: 'Harness',
          messages: 'Messages',
          active: 'Active',
          model: 'Model',
          branch: 'Branch',
          sessionId: 'Session',
          tool: 'Tool',
          id: 'Id',
          input: 'Input',
          result: 'Result',
          tag: 'Tag',
          sessions: 'Sessions',
        },
      },
      /** automation_list / automation_apply / automation_delete — casing mirrors collab. */
      automation: {
        listingAutomations: 'Listing automations…',
        automationsListed: 'Automations Listed',
        listAutomations: 'List Automations',
        readingAutomation: 'Reading automation…',
        automationDetail: 'Automation Read',
        readAutomation: 'Read Automation',
        listFailed: 'Automation List Failed',
        empty: 'No automations',
        automationCount: '{{count}} automations',
        automationCreated: 'Automation Created',
        createAutomation: 'Create Automation',
        automationUpdated: 'Automation Updated',
        updateAutomation: 'Update Automation',
        enableAutomation: 'Enable Automation',
        disableAutomation: 'Disable Automation',
        deleteAutomations: 'Delete Automations',
        confirmingCreate: 'Confirming create…',
        confirmingUpdate: 'Confirming update…',
        confirmingEnable: 'Confirming enable…',
        confirmingDisable: 'Confirming disable…',
        automationEnabled: 'Automation Enabled',
        automationDisabled: 'Automation Disabled',
        createFailed: 'Automation Create Failed',
        updateFailed: 'Automation Update Failed',
        enableFailed: 'Automation Enable Failed',
        disableFailed: 'Automation Disable Failed',
        createCancelled: 'Automation Create Cancelled',
        updateCancelled: 'Automation Update Cancelled',
        enableCancelled: 'Automation Enable Cancelled',
        disableCancelled: 'Automation Disable Cancelled',
        createRejected: 'Automation Create Rejected',
        updateRejected: 'Automation Update Rejected',
        enableRejected: 'Automation Enable Rejected',
        disableRejected: 'Automation Disable Rejected',
        confirmingDelete: 'Confirming delete…',
        automationsDeleted: 'Automations Deleted',
        automationsDeletedPartial: 'Partially Deleted',
        nothingDeleted: 'Nothing Deleted',
        deleteCancelled: 'Automation Delete Cancelled',
        deleteRejected: 'Automation Delete Rejected',
        deleteFailed: 'Automation Delete Failed',
        partialDeleteSummary: '{{deleted}} deleted · {{failed}} failed',
        deletedSection: 'Deleted',
        failedSection: 'Failed',
        enabled: 'on',
        disabled: 'off',
        runTargetHome: 'Home Thread',
        runTargetIsolated: 'Background session',
        fields: {
          name: 'Name',
          schedule: 'Schedule',
          status: 'Status',
          prompt: 'Prompt',
          agent: 'Agent',
          runTarget: 'Runs In',
        },
      },
      webhook: {
        listingWebhooks: 'Listing webhooks…',
        webhooksListed: 'Webhooks Listed',
        listWebhooks: 'List Webhooks',
        readingWebhook: 'Reading webhook…',
        webhookDetail: 'Webhook Read',
        readWebhook: 'Read Webhook',
        empty: 'No webhooks',
        webhookCount: '{{count}} webhooks',
        confirmingCreate: 'Confirming create…',
        confirmingUpdate: 'Confirming update…',
        confirmingEnable: 'Confirming enable…',
        confirmingDisable: 'Confirming disable…',
        webhookCreated: 'Webhook Created',
        webhookUpdated: 'Webhook Updated',
        webhookEnabled: 'Webhook Enabled',
        webhookDisabled: 'Webhook Disabled',
        createWebhook: 'Create Webhook',
        updateWebhook: 'Update Webhook',
        enableWebhook: 'Enable Webhook',
        disableWebhook: 'Disable Webhook',
        confirmingDelete: 'Confirming delete…',
        webhooksDeleted: 'Webhooks Deleted',
        webhooksDeletedPartial: 'Partially Deleted',
        nothingDeleted: 'Nothing Deleted',
        deleteWebhooks: 'Delete Webhooks',
        partialDeleteSummary: '{{deleted}} deleted · {{failed}} failed',
        deletedSection: 'Deleted',
        failedSection: 'Failed',
        enabled: 'on',
        disabled: 'off',
        fields: {
          name: 'Name',
          methods: 'Methods',
          path: 'Path',
          targets: 'Targets',
          status: 'Status',
          url: 'URL',
        },
      },
      dismissed: 'Dismissed',
      denied: 'Denied',
      error: 'Error',
      running: 'Running…',
      runningInline: 'Running…',
      timedOut: 'Timed out',
      outputFileExpired: 'Output file: {{path}} expired',
      commandPanel: 'Command',
      noOutput: '(no output)',
      moreFilesChanged_one: '{{count}} more file changed',
      moreFilesChanged_other: '{{count}} more files changed',
      editDiffUnavailable: 'Part of the diff is unavailable',
      collapse: 'Collapse',
      moreLines_one: '{{count}} more line',
      moreLines_other: '{{count}} more lines',
      showFullCommand: 'Show full command',
      collapseCommand: 'Collapse command',
      showFullOutput: 'Show full output',
      collapseOutput: 'Collapse output',
      outputLines_one: '{{count}} line of output',
      outputLines_other: '{{count}} lines of output',
      run: {
        goal: 'Goal',
        steps_one: '{{count}} step',
        steps_other: '{{count}} steps',
        running: 'Running',
        failed: 'Failed',
        interrupted: 'Interrupted',
        reason: {
          uncertain: 'Unsure',
          risky: 'Risky step',
          'no-progress': 'No progress',
          budget: 'Budget used',
          capability: 'Needs input',
          unknown: 'Paused',
        },
        answer: {
          abort: 'Stopped',
          accept: 'Accepted as done',
          continue: 'Continued',
          choice: 'Chose {{label}}',
          text: 'Typed “{{text}}”',
          handed: 'Handed over {{actions}} action(s), {{presets}} preset(s)',
          goal: 'goal revised: {{goal}}',
        },
        outcome: {
          worked: 'Worked',
          didnt: 'No change',
          unknown: 'No evidence either way',
        },
      },
      browser: {
        memory: interactionMemoryEn,
        navigate: 'Navigate',
        navigating: 'Navigating',
        open: 'Open Tab',
        opening: 'Opening Tab',
        close: 'Close Tab',
        closing: 'Closing Tab',
        snapshot: 'Snapshot',
        snapshotting: 'Taking snapshot',
        query: 'Query',
        querying: 'Querying',
        inspect: 'Inspect',
        inspecting: 'Inspecting',
        screenshot: 'Screenshot',
        screenshotting: 'Taking screenshot',
        click: 'Click',
        clicking: 'Clicking',
        hover: 'Hover',
        hovering: 'Hovering',
        type: 'Type',
        typing: 'Typing',
        press: 'Press',
        pressing: 'Pressing',
        scroll: 'Scroll',
        scrolling: 'Scrolling',
        scrollDown: 'down',
        scrollUp: 'up',
        drag: 'Drag',
        dragging: 'Dragging',
        select: 'Select',
        selecting: 'Selecting',
        waitFor: 'Wait For',
        waitingFor: 'Waiting For',
        evaluate: 'Evaluate',
        evaluating: 'Evaluating',
        tabs: 'Tabs',
        listingTabs: 'Listing Tabs',
        profiles: 'Profiles Listed',
        listingProfiles: 'Listing Profiles',
        resize: 'Resize',
        resizing: 'Resizing',
        networkStart: 'Record Network',
        recordingNetwork: 'Recording Network',
        networkStop: 'Collect Network',
        collectingNetwork: 'Collecting Network',
        networkWait: 'Wait For Request',
        waitingForRequest: 'Waiting For Request',
        networkBody: 'Response Body',
        loadingResponseBody: 'Loading Response Body',
        cookies: 'Cookies',
        readingCookies: 'Reading Cookies',
        uploadFile: 'Upload File',
        uploadingFile: 'Uploading File',
        download: 'Download',
        downloading: 'Downloading',
        downloaded: 'Downloaded',
        downloadBackground: 'Downloading In Background',
        downloadBackgroundHint: 'This file is still downloading. You will get a notification when it finishes.',
        downloadSaveTo: 'Save To…',
        downloadSaved: 'Saved',
        downloadSaveFailed: 'Could Not Save File',
        downloadPath: 'Path',
        downloadSize: 'Size',
        downloadMime: 'Type',
        downloadUrl: 'URL',
        downloadProgress: '{{loaded}} / {{total}}',
        listDownloads: 'List Downloads',
        listingDownloads: 'Listing Downloads',
        listDownloadsEmpty: 'No downloads captured',
        downloadStateCompleted: 'Completed',
        downloadStateProgressing: 'Downloading',
        downloadStateCancelled: 'Cancelled',
        downloadStateInterrupted: 'Interrupted',
        emulate: 'Emulate',
        emulating: 'Emulating',
        mock: 'Mock',
        mocking: 'Mocking',
        actionList: 'Browser Actions',
        listingActions: 'Listing Browser Actions',
        actionSave: 'Save Browser Action',
        savingAction: 'Saving Browser Action',
        actionDo: 'Run Browser Action',
        doingAction: 'Running Browser Action',
        act: 'Page Actions',
        acting: 'Running Page Actions',
        toolsList: 'List Page Tools',
        listingPageTools: 'Listing Page Tools',
        toolsCall: 'Call Page Tool',
        callingPageTool: 'Calling Page Tool',
        run: 'Browse',
        running: 'Browsing',
        runActions_one: '{{count}} action',
        runActions_other: '{{count}} actions',
        runPaused: 'Paused for a decision',
        runDone: 'Goal reached',
        runAborted: 'Handed back',
        pageToolsListed_one: 'Listed {{count}} Tool',
        pageToolsListed_other: 'Listed {{count}} Tools',
        pageToolsEmpty: 'No Page Tools',
        pageToolArguments: 'Arguments',
        elements_one: '{{count}} element',
        elements_other: '{{count}} elements',
        matches_one: '{{count}} match',
        matches_other: '{{count}} matches',
        tabsCount_one: '{{count}} tab',
        tabsCount_other: '{{count}} tabs',
        requests_one: '{{count}} request',
        requests_other: '{{count}} requests',
        cookiesCount_one: '{{count}} cookie',
        cookiesCount_other: '{{count}} cookies',
        downloads_one: '{{count}} download',
        downloads_other: '{{count}} downloads',
        actions_one: '{{count}} action',
        actions_other: '{{count}} actions',
        notFound: 'Not Found',
        viewport: 'Viewport',
        screenshotUnavailable: 'Screenshot No Longer Available',
        code: 'Code',
        result: 'Result',
        mockUrl: 'URL',
        mockStatus: 'Status',
        mockContentType: 'Content-Type',
        mockBody: 'Body',
      },
      computer: {
        run: 'Operate',
        running: 'Operating',
        runActions_one: '{{count}} action',
        runActions_other: '{{count}} actions',
        scrollUp: 'up',
        scrollDown: 'down',
        runPaused: 'Paused for a Decision',
        runDone: 'Goal Completed',
        runAborted: 'Run Stopped',
        memory: interactionMemoryEn,
        apps: 'Apps',
        listingApps: 'Listing Apps',
        focus: 'Focus App',
        focusing: 'Focusing App',
        launch: 'Launch App',
        launching: 'Launching App',
        snapshot: 'Snapshot',
        snapshotting: 'Taking snapshot',
        zoom: 'Zoom',
        zooming: 'Zooming',
        query: 'Query',
        querying: 'Querying',
        search: 'Search',
        searching: 'Searching',
        expand: 'Expand',
        expanding: 'Expanding',
        inspect: 'Inspect',
        inspecting: 'Inspecting',
        act: 'Control',
        acting: 'Controlling',
        click: 'Click',
        clicking: 'Clicking',
        type: 'Type',
        typing: 'Typing',
        press: 'Press',
        pressing: 'Pressing',
        scroll: 'Scroll',
        scrolling: 'Scrolling',
        drag: 'Drag',
        dragging: 'Dragging',
        movePointer: 'Move Pointer',
        movingPointer: 'Moving Pointer',
        waitFor: 'Wait For',
        waitingFor: 'Waiting For',
        screenshot: 'Desktop Screenshot',
        screenshotUnavailable: 'Screenshot No Longer Available',
        json: 'JSON',
        section: {
          tree: 'UI Structure',
          raw: 'Raw Result',
        },
        field: {
          app: 'App',
          window: 'Window',
          nodes: 'Nodes',
          omitted: 'Omitted',
          matches: 'Matches',
          outcome: 'Outcome',
          waitStatus: 'Wait',
          mode: 'Mode',
          state: 'State',
        },
        nodesCount_one: '{{count}} node',
        nodesCount_other: '{{count}} nodes',
        appsCount_one: '{{count}} running app',
        appsCount_other: '{{count}} running apps',
        windowsCount_one: '{{count}} window',
        windowsCount_other: '{{count}} windows',
        matchesCount_one: '{{count}} match',
        matchesCount_other: '{{count}} matches',
        outcome: {
          worked: 'Worked',
          didnt: 'No Effect',
          unknown: 'Unverified',
        },
        waitStatus: {
          preexisting: 'Already Matched',
          verified: 'Matched',
          failed: 'Not Matched',
        },
      },
      terminal: {
        list: { streaming: 'Listing terminals', action: 'List Terminals', done: 'Terminals Listed' },
        run: { streaming: 'Running in terminal', action: 'Run in Terminal', done: 'Command Started' },
        attach: { streaming: 'Attaching to terminal', action: 'Attach to Terminal', done: 'Terminal Attached' },
        close: { streaming: 'Closing terminal', action: 'Close Terminal', done: 'Terminal Closed' },
        snapshot: { streaming: 'Reading terminal', action: 'Read Terminal', done: 'Terminal Read' },
        act: { streaming: 'Sending input', action: 'Send Input', done: 'Input Sent' },
        waitFor: { streaming: 'Waiting for terminal', action: 'Wait for Terminal', done: 'Terminal Ready' },
        tabCount_one: '{{count}} tab',
        tabCount_other: '{{count}} tabs',
        waitGone: 'until “{{text}}” is gone',
        waitIdle: 'idle {{ms}} ms',
        waitExited: 'until it exits',
        actions: {
          typed: 'typed “{{text}}”',
          pressed: 'pressed {{key}}',
          raw: 'sent raw bytes',
          resized: 'resized to {{cols}}×{{rows}}',
          waited: 'waited {{ms}} ms',
        },
        reasons: {
          command_exited: 'The command has exited, so control of the tab was released.',
          user_took_over: 'You took over the tab.',
          held_by_other_session: 'Another session controls this tab.',
        },
        revealTab: 'Show in terminal panel',
      },
      device: {
        run: 'Operate',
        runRunning: 'Operating',
        runActions_one: '{{count}} action',
        runActions_other: '{{count}} actions',
        swipeUp: 'up',
        swipeDown: 'down',
        runPaused: 'Paused for a Decision',
        runDone: 'Goal Completed',
        runAborted: 'Run Stopped',
        memory: interactionMemoryEn,
        list: 'List Devices',
        listing: 'Listing devices',
        boot: 'Boot Device',
        booting: 'Booting device',
        alreadyRunning: 'Already Running',
        requestControl: 'Request Device',
        requestingControl: 'Requesting device',
        release: 'Release Device',
        releasing: 'Releasing device',
        configure: 'Set Device Environment',
        configuring: 'Setting device environment',
        releaseOutcome: {
          shutdown: 'Shut Down',
          detached: 'Left Running',
        },
        deviceCount_one: '{{count}} device',
        deviceCount_other: '{{count}} devices',
        noDevices: 'None available',
        recentlyUsed: 'Recently Used',
        alreadyControlled: 'Already Controlled',
        controlled: 'Controlling',
        busy: 'In Use',
        running: 'Running',
        stopped: 'Not Running',
        snapshot: 'Snapshot',
        snapshotting: 'Taking snapshot',
        query: 'Query',
        querying: 'Querying',
        search: 'Search',
        searching: 'Searching',
        inspect: 'Inspect',
        inspecting: 'Inspecting',
        act: 'Control',
        acting: 'Controlling',
        tap: 'Tap',
        tapping: 'Tapping',
        doubleTap: 'Double Tap',
        doubleTapping: 'Double Tapping',
        longPress: 'Long Press',
        longPressing: 'Long Pressing',
        swipe: 'Swipe',
        swiping: 'Swiping',
        pinch: 'Pinch',
        pinching: 'Pinching',
        press: 'Press Control',
        pressing: 'Pressing Control',
        type: 'Type',
        typing: 'Typing',
        pressKey: 'Press Key',
        pressingKey: 'Pressing Key',
        rotate: 'Rotate',
        rotating: 'Rotating',
        showKeyboard: 'Show Keyboard',
        showingKeyboard: 'Showing Keyboard',
        hideKeyboard: 'Hide Keyboard',
        hidingKeyboard: 'Hiding Keyboard',
        waitFor: 'Wait For',
        waitingFor: 'Waiting For',
        screenshot: 'Device Screenshot',
        screenshotUnavailable: 'Screenshot No Longer Available',
        json: 'JSON',
        moving: 'Unsettled',
        movingHint: 'The screen was still animating, so positions are approximate.',
        truncated: 'Truncated',
        matchesCount_one: '{{count}} match',
        matchesCount_other: '{{count}} matches',
        outcome: {
          worked: 'Worked',
          didnt: 'No Effect',
          unknown: 'Unverified',
        },
        waitStatus: {
          preexisting: 'Already Matched',
          verified: 'Matched',
          timeout: 'Timed Out',
        },
      },
      reportFindings: {
        title: 'Code Review',
        reporting: 'Reporting findings',
        findingCount_one: '{{count}} finding',
        findingCount_other: '{{count}} findings',
        noFindings: 'Nothing to flag',
        failureScenario: 'Fails when',
        levelHint: 'Review effort',
        level: {
          low: 'low',
          medium: 'medium',
          high: 'high',
          xhigh: 'xhigh',
          max: 'max',
        },
        verdict: {
          confirmed: 'Confirmed',
          plausible: 'Plausible',
        },
        outcome: {
          fixed: 'Fixed',
          skipped: 'Skipped',
          noChangeNeeded: 'No change needed',
        },
      },
      listAgents: {
        listing: 'Listing agents',
        listAgents: 'List Agents',
        agentsListed: 'Agents Listed',
        none: 'No reachable agents',
        truncated_one: '+{{count}} more',
        truncated_other: '+{{count}} more',
        group: {
          subagents: 'Subagents',
          peers: 'Peer sessions',
          others: 'Other sessions',
        },
        count: {
          subagents_one: '{{count}} subagent',
          subagents_other: '{{count}} subagents',
          peers_one: '{{count}} peer',
          peers_other: '{{count}} peers',
          others_one: '{{count}} other session',
          others_other: '{{count}} other sessions',
          agents_one: '{{count}} agent',
          agents_other: '{{count}} agents',
        },
        status: {
          running: 'Running',
          waiting: 'Waiting on a human',
          idle: 'Idle',
          offline: 'Offline',
          unknown: 'Unknown',
        },
      },
      manageTask: {
        managing: 'Managing task',
        manageTask: 'Manage Task',
        taskManaged: 'Task Managed',
        listing: 'Listing background tasks',
        listTasks: 'List Background Tasks',
        tasksListed: 'Background Tasks Listed',
        checkingStatus: 'Checking task status',
        checkStatus: 'Check Task Status',
        statusChecked: 'Task Status Checked',
        stopping: 'Stopping task',
        stopTask: 'Stop Task',
        taskStopped: 'Task Stopped',
        sendingInput: 'Sending task input',
        sendInput: 'Send Task Input',
        inputSent: 'Task Input Sent',
        none: 'No running tasks',
        runningCount_one: '{{count}} running task',
        runningCount_other: '{{count}} running tasks',
        truncatedLines_one: '{{count}} earlier line truncated',
        truncatedLines_other: '{{count}} earlier lines truncated',
        noLogOutput: 'No log output yet',
        inputLabel: 'Sent input',
        status: {
          running: 'Running',
          done: 'Completed',
          error: 'Failed',
          cancelled: 'Cancelled',
          unknown: 'Unknown',
        },
      },
      swarm: {
        readingBoard: 'Reading board',
        readBoard: 'Read Board',
        boardRead: 'Board Read',
        postingMessage: 'Posting message',
        postMessage: 'Post Message',
        messagePosted: 'Message Posted',
        waiting: 'Waiting on board',
        swarmWait: 'Swarm Wait',
        waited: 'Swarm Wait',
      },
      manageSubagents: {
        managing: 'Managing subagents',
        manageSubagents: 'Manage Subagents',
        subagentsManaged: 'Subagents Managed',
        listing: 'Listing subagents',
        listSubagents: 'List Subagents',
        subagentsListed: 'Subagents Listed',
        listingPeers: 'Listing peer subagents',
        listPeers: 'List Peer Subagents',
        peersListed: 'Peer Subagents Listed',
        stopping: 'Stopping subagents',
        stopSubagents: 'Stop Subagents',
        subagentsStopped: 'Subagents Stopped',
        stoppingAll: 'Stopping all subagents',
        stopAllSubagents: 'Stop All Subagents',
        allSubagentsStopped: 'All Subagents Stopped',
        none: 'No active subagents',
        noneToKill: 'No active subagents',
        activeCount_one: '{{count}} active subagent',
        activeCount_other: '{{count}} active subagents',
        stoppedCount_one: '{{count}} stopped',
        stoppedCount_other: '{{count}} stopped',
        targetCount_one: '{{count}} subagent',
        targetCount_other: '{{count}} subagents',
        stoppedRolesLabel: 'Stopped roles',
        targetsLabel: 'Targets',
        state: {
          running: 'Running',
          waiting: 'Waiting',
          idle: 'Idle',
          canceling: 'Stopping',
          errored: 'Failed',
          unknown: 'Unknown',
        },
      },
      schedule: {
        scheduling: 'Scheduling',
        schedule: 'Schedule',
        scheduled: 'Scheduled',
        settingTimer: 'Setting timer',
        setTimer: 'Set Timer',
        timerSet: 'Timer Set',
        schedulingCron: 'Scheduling cron',
        scheduleCron: 'Schedule Cron',
        cronScheduled: 'Cron Scheduled',
        promptLabel: 'Wakeup prompt',
        taskLabel: 'Background task',
        conditionLabel: 'Cancel early on',
        conditionAny: 'Any message',
        daemonBadge: 'Daemon',
        exactBadge: 'Exact timing',
        maxIterations_one: '{{count}} run max',
        maxIterations_other: '{{count}} runs max',
      },
      defineSubagent: {
        defining: 'Defining subagent',
        defineSubagent: 'Define Subagent',
        subagentDefined: 'Subagent Defined',
        capabilitiesLabel: 'Capabilities',
        systemPromptLabel: 'System prompt',
        capWriteTools: 'Write & shell',
        capMcpTools: 'MCP tools',
        capSubagentTools: 'Subagents',
        capReadOnly: 'Read-only',
      },
      mcpResource: {
        listing: 'Listing MCP resources',
        listResources: 'List MCP Resources',
        resourcesListed: 'MCP Resources Listed',
        reading: 'Reading MCP resource',
        readResource: 'Read MCP Resource',
        resourceRead: 'MCP Resource Read',
        none: 'No resources found',
        resourceCount_one: '{{count}} resource',
        resourceCount_other: '{{count}} resources',
        offloadedTo: 'Saved to {{path}}',
        mediaContent: 'Media: {{media}}',
        binarySkipped: 'Binary content omitted',
      },
      mcpAppTools: {
        toolsList: 'List App Tools',
        listingTools: 'Listing App Tools',
        toolsListed_one: 'Listed {{count}} App Tool',
        toolsListed_other: 'Listed {{count}} App Tools',
        toolsEmpty: 'No App Tools',
        toolsCall: 'Call App Tool',
        arguments: 'Arguments',
        result: 'Result',
      },
    },
    workflow: {
      running: 'Running',
      elapsed: 'Elapsed',
      agentState: 'Status',
      phase: 'Phase',
      toolCalls: 'Tool Calls',
      tokens: 'Tokens',
      transcriptUnavailable: 'Tool-level transcript is unavailable for this agent; showing final output.',
      transcriptUnavailableEmpty: 'Tool-level transcript is unavailable for this agent.',
      agentStatus: {
        done: 'Done',
        running: 'Running',
        failed: 'Failed',
        stopped: 'Stopped',
        queued: 'Queued',
      },
    },
    subagent: {
      spawning: 'Spawning subagent...',
      runningInBackground: 'Running in background',
      running: 'Running',
      done: 'Done',
      failed: 'Failed',
      stopped: 'Stopped',
      diagnostic: 'Failure detail',
      output: 'Output',
      prompt: 'Prompt',
      title: 'Subagent',
      notFound: 'Subagent not found',
      openFullView: 'Open full view',
      noActivity: 'No activity recorded',
      retrying: 'Rate limited — retrying ({{attempt}}/{{max}})',
    },
    advisor: {
      title: 'Advisor',
      reviewing: 'Reviewing the conversation…',
      reviewed: 'Reviewed the conversation',
      redacted: 'The advice is encrypted; only the model can read it.',
      error: 'Advisor failed: {{code}}',
    },
    orchestrator: {
      executor: 'Executor',
      statusReport: 'Status Report',
      handoffToExecutor: 'Handed off to Executor',
      handingOffToExecutor: 'Handing off to Executor',
      handoffToPlanner: 'Handed back to Planner',
      handingBackToPlanner: 'Handing back to Planner',
      planLabel: 'Handoff plan',
      reportLabel: 'Status report',
    },
    codexCollab: {
      openFullView: 'Open full view',
      backToMain: 'Back to main',
    },
    codexCommands: {
      resetDesc: 'Reset Codex thread',
      loginDesc: 'Sign in to ChatGPT',
      logoutDesc: 'Sign out of ChatGPT',
      reviewDesc: 'Review code changes',
      compactDesc: 'Compact thread context',
      planDesc: 'Enter plan mode',
      addDirDesc: 'Manage additional working directories',
      providerDesc: 'Choose API provider for this session',
      mcpDesc: 'View MCP servers in this session',
    },
    addDir: {
      nextTurn: 'Directory will be available to Codex on the next turn',
      errors: {
        duplicate: 'Directory is already added',
        notFound: 'Directory not found',
        notDirectory: 'Path is not a directory',
        sameAsProject: 'Directory is the project itself',
        sameRepo: 'Directory belongs to the same git repository as the project',
        tooMany: 'A project can hold at most {{count}} folders',
        saveFailed: 'Could not save the project folders',
      },
    },
    providerPopup: {
      title: 'Choose a provider for this session',
      addProvider: 'Add new provider…',
      willSwitchAfterStreaming: 'Will switch after current response',
    },
    mcpPopup: {
      title: 'MCP Servers',
      liveBadge: 'Live · {{harness}} session',
      probeBadge: 'Probed from config · no active session',
      empty: 'No MCP servers configured for this project',
      emptyHint: 'Add servers in Settings → MCP',
      manageInSettings: 'Manage in Settings',
      refresh: 'Refresh',
      noActiveSession: 'Start a turn to load live MCP status',
      errorBadge: 'error',
      authBadge: 'auth',
      authenticate: 'Authenticate {{name}}',
      initProgress: 'Connecting {{connected}}/{{total}}',
    },
    apiRetry: {
      retrying: 'Retrying API request ({{attempt}}/{{max}})…',
      retryingNoMax: 'Retrying API request ({{attempt}})…',
      exhausted: 'API retries exhausted',
      failed: 'API request failed',
      tryAgain: 'Try Again',
    },
    messageTime: {
      today: 'Today {{time}}',
      yesterday: 'Yesterday {{time}}',
    },
    sleeping: 'Sleeping',
    compaction: {
      compacted: 'Conversation Compacted',
      compacting: 'Compacting conversation…',
      failed: 'Compaction failed',
      triggerAuto: 'auto',
      triggerManual: 'manual',
      showHistory: 'Show history',
      hideHistory: 'Hide history',
    },
    slashCommand: {
      groupCommands: 'Slash commands',
      groupSkills: 'Skills',
    },
    mentionPopup: {
      groupCollaborators: 'Collaborators',
      groupCapabilities: 'Built-in',
      groupSessions: 'Sessions',
      groupDesktopApps: 'Desktop Apps',
      groupAgents: 'Agents',
      groupMiniApps: 'Mini apps',
      groupFiles: 'Files',
      capabilityComputer: 'Computer Use',
      capabilityBrowser: 'Super Browser',
      capabilityWidget: 'Widget',
      capabilitySession: 'Session',
      groupSessionProjects: 'Project scope',
      groupRecentSessions: 'Recent',
      noSessions: 'No matching sessions',
      noRecentSessions: 'No recent sessions',
      hintSelectSession: 'select session',
      hintCompleteProject: 'complete project',
      hintTypeTitle: 'type title to search',
      loadingSessions: 'Loading…',
      capabilityEnvironment: 'Environment',
      capabilityBot: 'Bots',
      capabilityMemory: 'Memory',
      capabilityProject: 'Projects',
      sectionBots: 'Bots',
      sectionMemory: 'Memory Notes',
      sectionProjects: 'Bound Repositories',
      emptyBots: 'No other bots available.',
      emptyMemory: 'No memory notes yet.',
      emptyProjects: 'No matching projects.',
      hintSelectBot: 'select bot',
      hintSelectMemory: 'select note',
      hintSelectProject: 'select project',
      groupEnvironments: 'Environments',
      noEnvironments: 'No matching environments',
      noEnvironmentTargets: 'No machines to mention',
      hintSelectEnvironment: 'select environment',
      hintTypeEnvironment: 'type a name',
      hintNavigate: 'navigate',
      hintClose: 'close',
      loadingEnvironments: 'Loading…',
      capabilityAgentEnvironment: 'Agent on Another Machine',
      groupAgentEnvironments: 'Machines',
      noAgentEnvironmentTargets: 'No other machine can run a collaborator for this session',
      agentEnvironmentsFailed: 'Could not list other machines',
      noAgentsOnEnvironment: 'No matching collaborators on this machine',
      agentEnvironmentCount: '{{count}} collaborators',
      hintOpenEnvironment: 'open machine',
      hintSelectAgent: 'select collaborator',
      environmentCliNode: 'Remote node',
      environmentRemoteDesktop: 'Remote desktop',
      environmentLocal: 'This machine',
      environmentConnected: 'connected',
      environmentConnecting: 'connecting',
      environmentOffline: 'offline',
      environmentNeedsUpgrade: 'needs upgrade',
      capabilityGit: 'Git',
      capabilityGh: 'GitHub',
      groupGitKinds: 'Ref type',
      groupGitBranches: 'Branches',
      groupGitCommits: 'Commits',
      groupGitWorktrees: 'Worktrees',
      groupGitTags: 'Tags',
      groupGitIssues: 'Issues',
      groupGitPrs: 'Pull requests',
      gitKindBranch: 'Branch',
      gitKindCommit: 'Commit',
      gitKindWorktree: 'Worktree',
      gitKindTag: 'Tag',
      gitKindIssue: 'Issue',
      gitKindPr: 'Pull request',
      gitKindBranchHint: 'local branches, current first',
      gitKindCommitHint: 'recent history · search by message or sha',
      gitKindWorktreeHint: 'linked checkouts of this repository',
      gitKindTagHint: 'newest tags first',
      gitKindIssueHint: 'by number or title',
      gitKindPrHint: 'by number or title',
      gitPickKind: 'choose ref type',
      gitNeedQueryShort: 'type to filter…',
      ghNeedQueryShort: 'number or search…',
      gitCurrent: 'current',
      gitStateOpen: 'open',
      gitStateClosed: 'closed',
      gitStateMerged: 'merged',
      gitStateDraft: 'draft',
      gitNotRepoHint: 'Not a git repository',
      gitUnsupportedHint: 'Update the remote node to mention git refs',
      ghUnavailableHint: 'Needs the gh CLI signed in and a GitHub remote',
      recheckCapabilities: 'Check Again',
      gitLoadError: 'Could not read git refs',
      noGitKinds: 'No matching ref type',
      noGitRefs: 'No matching refs',
      noGhItems: 'No matching issues or pull requests',
      noGitBranches: 'No matching branches',
      noGitCommits: 'No matching commits',
      noGitWorktrees: 'No matching worktrees',
      noGitTags: 'No matching tags',
      noGitIssues: 'No matching issues',
      noGitPrs: 'No matching pull requests',
      hintCompleteGitKind: 'complete ref type',
      hintSelectGitRef: 'select ref',
      hintTypeGitQuery: 'type to filter',
      mcpSearching: 'Searching…',
      mcpNoMatches: 'No matches',
      mcpSearchFailed: 'Search failed',
      mcpUnavailable: "Couldn't reach MCP servers",
      mcpIncomplete: "Some MCP servers haven't answered yet",
      mcpSentContent: 'Sent to the agent with the message ({{count}} characters):',
      mcpSentTruncated: 'Sent to the agent with the message: the first {{count}} characters, the rest left out:',
      mcpSentLinkOnly: 'Only the link was sent; the agent reads the resource itself if it needs it.',
      mcpPreviewContent: 'Will be sent to the agent with the message ({{count}} characters, read again at send):',
      mcpPreviewTruncated: 'Will be sent to the agent with the message: the first {{count}} characters, read again at send:',
      mcpPreviewLinkOnly: "This resource can't be inlined; only the link will be sent.",
      mcpPreviewLoading: 'Reading the resource…',
      mcpPreviewFailed: "Couldn't read it now; SuperOne tries again when you send.",
      loadingGitRefs: 'Loading…',
      disabled: 'Off',
      computerUseDisabledHint: 'Enable Computer Use in Settings first',
      browserDisabledHint: 'Enable Browser CDP in Settings first',
    },
    linkSafety: {
      openExternal: 'Open link',
      copyLink: 'Copy link',
      copied: 'Copied',
      openLink: 'Open in external browser',
      openInApp: 'Open in built-in browser',
      openInAppHint: 'Tips: <key/>-click a link to open in the built-in browser',
    },
    browser: {
      addressPlaceholder: 'Search or enter a URL',
      previewLabel: 'Browser picture in picture',
      previewExpandedLabel: 'Expanded browser preview',
      previewHide: 'Hide browser preview',
      previewExpand: 'Expand browser preview',
      previewShrink: 'Shrink browser preview',
      screenshotCopied: 'Screenshot copied to clipboard',
      screenshotFailed: 'Failed to capture screenshot',
      quickAnnotate: 'Quick Annotation',
      quickAnnotateWithScreenshot: 'Quick Annotation with Screenshot',
      copyText: 'Copy Text',
      addTextToChat: 'Add Text to Chat',
      addImageToChat: 'Add Image to Chat',
      copyImage: 'Copy Image',
      copyImageAddress: 'Copy Image Address',
      saveImage: 'Save Image',
      imageSaved: 'Image saved',
      imageSaveFailed: 'Failed to save image',
      openLinkNewTab: 'Open Link in New Tab',
      openLinkExternal: 'Open Link in External Browser',
      copyLink: 'Copy Link Address',
      inspect: 'Inspect',
      annotateEnter: 'Annotate',
      annotateExit: 'Exit annotate mode',
      annotating: 'Annotating',
      annotateElement: 'Element',
      annotateRegion: 'Region',
      annotationCount_one: '{{count}} annotation',
      annotationCount_other: '{{count}} annotations',
      annotatePlaceholder: 'Add a note…',
      annotateConfirm: 'Add',
      annotateCancel: 'Cancel',
      annotateScreenshot: 'Screenshot',
      styleColor: 'Text color',
      styleBackground: 'Background',
      styleSize: 'Font size',
      styleWeight: 'Font weight',
      styleRadius: 'Radius',
      stylePadding: 'Padding',
      searchFor: 'Search for "{{query}}"',
      bookmark: 'Add Bookmark',
      bookmarkEdit: 'Edit Bookmark',
      bookmarkAdded: 'Bookmark Added',
      bookmarkName: 'Name',
      bookmarkUrl: 'URL',
      bookmarkNoFolder: 'No folder',
      bookmarkRemove: 'Remove',
      bookmarkDone: 'Done',
      bookmarks: 'Bookmarks',
      openExternal: 'Open in External Browser',
      screenshot: 'Screenshot',
      profileBot: 'Bot profile',
      profileBotHint: 'This bot\'s own sign-ins. Yours are not in it.',
      profileUserDefault: 'User Default',
      profileAgentDefault: 'Agent Default',
      profilePrivate: 'Private',
      profileSwitch: 'Switch Profile',
      profileLockedHint: 'Profiles can only be switched on a new tab before loading a page.',
      profileManage: 'Manage Profiles',
      loopbackTarget: 'Open Localhost On',
      loopbackThisComputer: 'This Computer',
      loopbackOffline: 'Offline',
      loopbackUnavailable: 'Unavailable',
      loopbackHint: 'Localhost addresses in this tab open on the selected machine. Each machine keeps its own cookies and site data.',
      zoom: 'Zoom',
      zoomIn: 'Zoom In',
      zoomOut: 'Zoom Out',
      zoomReset: 'Reset',
      newFolder: 'New folder',
      newFolderName: 'New folder',
      renameFolder: 'Rename folder',
      folderNamePlaceholder: 'Folder name',
      folderExists: 'A folder with this name already exists',
      removeFromFolder: 'Remove from folder',
      noBookmarks: 'No bookmarks yet',
      deleteFolder: 'Delete folder',
      emptyFolder: 'Empty',
      insecureTitle: 'Your connection is not private',
      insecureBody: 'Attackers might be trying to steal your information from {{host}} (for example, passwords, messages, or credit cards).',
      insecureDetails: 'Advanced',
      insecureHide: 'Hide details',
      insecureAdvanced: 'This site’s security certificate could not be verified. Proceeding may expose your data to attackers.',
      insecureProceed: 'Continue to {{host}} (unsafe)',
      insecureBack: 'Back to safety',
      insecureReasonExpired: 'This site’s security certificate has expired, so its identity cannot be verified.',
      insecureReasonName: 'This site’s security certificate does not match its address, so its identity cannot be verified.',
      insecureReasonAuthority: 'This site’s security certificate is not trusted (self-signed or from an unknown authority).',
      insecureReasonGeneric: 'This site’s security certificate could not be verified.',
      downloads: 'Downloads',
      downloadsEmpty: 'No downloads yet',
      downloadsClear: 'Clear',
      downloadsClearItem: 'Remove from list',
      downloadCancel: 'Cancel',
      downloadOpen: 'Open',
      downloadShowInFolder: 'Show in Folder',
      downloadCancelled: 'Cancelled',
      downloadFailed: 'Failed',
      downloadCompleted: 'Completed',
    },
    reasoning: {
      thinking: 'Thinking...',
      thinkingSeconds: 'Thinking for {{count}}s...',
      thought: 'Thought',
      thoughtSeconds: 'Thought for {{count}}s',
    },
    mermaid: {
      label: 'Mermaid',
      error: 'Mermaid Error:',
    },
  },
  resources: {
    sectionUser: 'User',
    sectionProject: 'Project',
    agents: {
      title: 'Subagents',
      subtitle: 'Browse custom agent definitions',
      empty: 'No agents found',
      emptyHint: 'User: ~/.claude/agents/ | Project: .claude/agents/',
    },
    skills: {
      title: 'Skills',
      subtitleClaude: 'Manage Claude Code skills',
      subtitleCodex: 'Manage Codex skills',
      empty: 'No skills found',
      emptyHintClaude: 'User: ~/.claude/skills/ | Project: .claude/skills/',
      emptyHintCodex: 'User: ~/.agents/skills/, ~/.codex/skills/ (incl. .system) | Project: .agents/skills/, .codex/skills/',
      install: 'Install Skill',
      selectFile: 'Select a file to preview',
      deleteTitle: 'Delete Skill?',
      deleteDescSuffix: 'will be removed from your skills.',
      deleting: 'Deleting...',
      delete: 'Delete',
      deleteTooltip: 'Delete skill',
      previewToggle: 'Preview',
      sourceToggle: 'Source',
      hideFromAgent: 'Hide from Agent',
      showToAgent: 'Show to Agent',
      disabled: 'Disabled',
      builtin: 'Built-in',
      plugin: 'Plugin',
      readonly: 'Read-only',
    },
    providers: {
      title: 'Providers',
      subtitleClaude: 'Configure third-party Anthropic-compatible API providers',
      subtitleCodex: 'Configure third-party OpenAI-compatible API providers for Codex',
      subtitleUnified: 'Manage API providers and their capabilities (chat, image, …)',
      activateFor: 'Activate for',
      enabled: 'Enabled',
      subscriptions: 'Subscription',
      apiPlatforms: 'API Platform',
      disabled: 'Disabled',
      selectHint: 'Select a provider to view and edit its configuration',
      defaultImageProviderLabel: 'Default Image Provider',
      defaultImageProviderDescription: 'Used by the image tool when no provider is specified. Its first enabled model is the default.',
      defaultImageProviderAuto: 'Auto (First Usable)',
      add: 'Add Provider',
      addCustom: 'Add Custom Provider',
      addKey: 'Add Key',
      newKey: 'New Key',
      others: 'Others',
      keyCount_one: '{{count}} key',
      keyCount_other: '{{count}} keys',
      accountCount_one: '{{count}} account',
      accountCount_other: '{{count}} accounts',
      accountPlan: 'Plan',
      accountEmail: 'Email',
      accountOrg: 'Organization',
      accountSignIn: 'Sign-In',
      accountNotSignedIn: 'Not Signed In',
      accountLoading: 'Loading account…',
      claudeAccountsTitle: 'Claude Accounts',
      claudeSignInAccount: 'Sign In with Claude',
      claudePendingAccount: 'Account identity pending',
      claudeIdentityUnavailable: 'Unable to verify account identity. Refresh to retry.',
      accountUsageUnavailable: 'Usage unavailable. Refresh to retry.',
      claudeSigningIn: 'Complete sign-in in your browser…',
      claudeAddAccount: 'Add account',
      claudeSignOutAccount: 'Sign out',
      claudeAccountAdded: 'Signed in as {{email}}',
      claudeAccountAddFailed: 'Sign-in did not complete',
      codexNeedsProject: 'Open a project to view the Codex account',
      keyNameDuplicate: 'A key with this name already exists on this platform',
      deleteKeyTitle: 'Delete Key',
      deleteKeyDescription: 'Delete key "{{name}}"? This action cannot be undone.',
      setDefault: 'Set as Default',
      default: 'Default',
      defaultLabelClaude: 'Claude Code (Official)',
      defaultLabelCodex: 'Codex (Official)',
      defaultLabelAntigravity: 'Antigravity (Official)',
      defaultLabelDeepseek: 'DeepSeek (Official)',
      defaultDescClaude: 'Uses system environment / Claude CLI auth',
      defaultDescCodex: 'Uses Codex session auth (ChatGPT login or API key)',
      empty: 'No third-party providers configured',
      emptyHint: 'Click "Add Provider" to add a third-party API',
      updateAvailable: 'Sync from Preset',
      official: 'Official',
      useForTitle: 'Use This Platform for',
      useForClaude: 'Claude',
      useForCodex: 'Codex',
      useForImage: 'Image Generation',
      useForVideo: 'Video Generation',
      useForTts: 'Text to Speech',
      useForAsr: 'Speech to Text',
      getKey: 'Get a Key',
      apiKeys: 'API Keys',
      keyLabel: 'Key Name',
      keyNameConflict: 'A key with this name already exists',
      notSet: 'Not Set',
      customName: 'Platform name (leave blank to auto-detect)',
      platformName: 'Platform name',
      refreshIcon: 'Update icon',
      baseUrl: 'Base URL',
      relayHint: 'Enter the site root or any /v1 URL. The site name and icon are filled in automatically. Then click Discover Models.',
      draftDiscoverHint: 'Fill in the base URL and API key, then click Discover Models.',
      discoverModelsDone: 'Models discovered — review the checked formats/capabilities and the model list below.',
      relayDetected: 'Detected {{kind}} — review the checked formats and model list below.',
      relayDetectedNamed: 'Detected {{kind}} ({{name}}) — review the checked formats and model list below.',
      relayKindNewApi: 'New API',
      relayKindOneApi: 'One API',
      relayKindSub2api: 'Sub2API',
      relayKindOpenaiCompatible: 'OpenAI-compatible',
      apiKey: 'API Key',
      formats: 'Compatible Formats',
      capabilities: 'Capabilities',
      familyAnthropic: 'Anthropic (Claude)',
      familyOpenai: 'OpenAI',
      familyGoogle: 'Google (Gemini)',
      familyVolcengine: 'Volcengine Ark',
      familyNewapi: 'New API Relay',
      familyElevenlabs: 'ElevenLabs',
      familyTypesafe: 'TypeSafe',
      enableEndpoint: 'Enable this endpoint',
      endpointDisabledHint: 'This endpoint is off. Its settings are kept and will apply again when you turn it back on.',
      endpointSharedWith: 'Shares this endpoint with {{protocols}} — these settings apply to all of them.',
      protocolAnthropicMessages: 'Messages',
      protocolOpenaiChatCompletion: 'Chat Completions',
      protocolOpenaiResponses: 'Responses',
      protocolOpenaiImages: 'Images',
      protocolOpenaiAudio: 'Audio',
      protocolOpenaiVideo: 'Sora Video',
      protocolArkImages: 'Seedream Images',
      endpointRoute: 'Route',
      protocolArkVideo: 'Seedance Video',
      protocolNewapiVideo: 'NewAPI Video',
      protocolGoogleGenerative: 'generateContent',
      protocolGoogleVideo: 'Veo Video',
      protocolElevenlabsAudio: 'Speech',
      protocolTypesafeSystemone: 'System One',
      protocolOpenaiDecisions: 'Decisions',
      protocolGoogleDecisions: 'Decisions',
      taskChat: 'Chat',
      taskImage: 'Image Generation',
      taskVideo: 'Video Generation',
      taskTts: 'Text-to-Speech',
      taskAsr: 'Speech-to-Text',
      taskDecision: 'Decision',
      defaultKeyName: 'Key',
      advanced: 'Advanced Settings',
      claudeBaseUrl: 'Base URL (Claude Compatible)',
      capabilitiesNeedKey: 'Select or add an API key to edit formats for that key.',
      capabilitiesPerKeyHint: 'Formats and capabilities are saved on the selected key, not shared across keys.',
      selectModel: 'Select a Model',
      modelNone: 'None',
      oneMillionHint: 'Enable the 1M-token context window (adds the [1m] suffix).',
    },
    providerDialog: {
      addTitle: 'Add Provider',
      addDescription: 'Select a provider template to get started',
      editDescription: 'Update provider configuration',
      name: 'Name',
      namePlaceholder: 'Provider Name',
      keyName: 'Key Name',
      keyNamePlaceholder: 'default',
      apiKey: 'API Key',
      getApiKey: 'Get API Key',
      envShow: 'Show Environment Variables',
      envHide: 'Hide Environment Variables',
      advancedShow: 'Show Advanced Options',
      advancedHide: 'Hide Advanced Options',
      baseUrl: 'Base URL',
      addVariable: 'Add Variable',
      pasteEnv: 'Paste .env',
      applyPaste: 'Apply',
      environmentVariables: 'Environment Variables',
      modelMapping: 'Model Mapping',
      modelMappingPick: 'Select',
      modelMappingManual: 'Manual',
      imageCapability: 'Image Generation',
      mediaModels: 'Models',
      addModel: 'Add Model',
      modelIdPlaceholder: 'Model ID',
      modelNamePlaceholder: 'Display Name',
      bucketDefault: 'Default',
      bucketSubagent: 'Subagent',
      testing: 'Connecting...',
      fetchingModels: 'Fetching model list...',
      chatProbing: 'Model list OK, testing a real conversation...',
      connected: 'Connected ✓',
      connectedAll: 'All {{count}} endpoints connected ✓',
      connectionFailed: 'Connection failed',
      unknownError: 'Unknown error',
      noAgentConfig: 'No config for this agent',
      test: 'Connection Test',
      testEndpoint: 'Test',
      save: 'Save',
      delete: 'Delete',
      sync: 'Sync from Preset',
      syncTitle: 'Sync from {{name}} Preset',
      syncDescription: 'Pick what to sync. Newly added items are checked by default; items that differ from your current values are unchecked — enable them only if you want to override.',
      syncNoChanges: 'This provider already matches the preset exactly.',
      syncSupportedAgentsAdded: 'Newly Supported Agents',
      syncExtraEnvSection: 'Environment Variables',
      syncModelEnvSection: 'Model Mappings',
      syncBaseUrlSection: 'Base URL',
      syncEmptyPlaceholder: '<empty, filled by API key>',
      syncApply: 'Apply',
      models: {
        title: 'Models',
        count: '{{count}} models available',
        search: 'Search Models…',
        refresh: 'Fetch Models',
        released: 'Released {{date}}',
        knowledge: 'Knowledge {{date}}',
        maxOutput: 'Max Out',
        priceIn: 'In',
        priceOut: 'Out',
        empty: 'No models match.',
        noEntry: 'No models.dev catalog entry matched this platform. Configured model ids still work.',
        copied: 'Copied',
        all: 'All',
        chat: 'Chat',
        image: 'Image',
        video: 'Video',
        tts: 'TTS',
        asr: 'ASR',
        decision: 'Decision',
        vision: 'Vision',
        tools: 'Tools',
        reasoning: 'Reasoning',
        enabledGroup: 'Enabled',
        disabledGroup: 'Disabled',
        lockedHint: 'Always on — used by your model mapping.',
        addCustom: 'Add Model',
        customGroup: 'Custom',
        usedFor: 'Used for',
        endpointFor: '{{task}} endpoint',
        add: 'Add',
        duplicate: 'This model id already exists.',
        deleteCustom: 'Remove custom model',
        editModel: 'Edit model',
        discover: 'Discover Models',
        discoverError: 'Could not discover models: {{message}}',
        discoverEmpty: 'No models were discovered on this endpoint.',
        discoverTruncated: 'Showing the first 500 discovered models.',
        discoveredGroup: 'Discovered',
        enableAllDiscovered: 'Enable All',
        disableAllDiscovered: 'Disable All',
      },
    },
    mcp: {
      title: 'MCP Servers',
      subtitle: 'Manage Model Context Protocol server configurations',
      add: 'Add Server',
      refresh: 'Refresh',
      library: 'Library',
      statusDisabled: 'disabled',
      statusConnecting: 'connecting...',
      statusFailed: 'failed',
      toolsCount_one: '{{count}} tool',
      toolsCount_other: '{{count}} tools',
      empty: 'No MCP servers configured',
      emptyHintClaude: 'User: ~/.claude.json | Project: .claude/settings.json, .mcp.json',
      emptyHintCodex: 'User: ~/.codex/config.toml | Project: .codex/config.toml',
      emptyHintDsh: 'User: ~/.dsh/profiles/web/cordis.patch.yml',
      claudeAiTitle: 'Claude.ai',
      claudeAiFetching: 'Fetching claude.ai servers...',
      claudeAiEmpty: 'No claude.ai MCP servers found',
      tools: 'Tools',
      noToolsConnected: 'No tools available',
      noToolsDisabled: 'Enable the server to see available tools',
      noToolsDisconnected: 'Connect the server to see available tools',
      toolPermission: {
        label: 'Permission for {{name}}',
        hint: 'Claude permission rules. Ask confirms before every call, even when the session would allow it; Deny blocks the tool.',
        default: 'Default',
        allow: 'Allow',
        ask: 'Ask',
        deny: 'Deny',
      },
      form: {
        title: 'Add MCP Server',
        paste: 'Paste',
        pasteTooltip: 'Paste MCP server config from clipboard (JSON or URL)',
        name: 'Name',
        namePlaceholder: 'my-server',
        type: 'Type',
        command: 'Command',
        commandPlaceholder: 'npx',
        args: 'Args (space-separated)',
        argsPlaceholder: '-y @modelcontextprotocol/server-filesystem',
        env: 'Environment Variables',
        url: 'URL',
        urlPlaceholder: 'https://api.example.com/mcp',
        headers: 'Headers',
        scope: 'Scope',
        scopeUser: 'user',
        scopeProject: 'project',
        verifying: 'Verifying...',
        adding: 'Adding Server...',
        add: 'Add',
        verified: 'Verified',
        verificationFailed: 'Connection verification failed',
        addFailed: 'Failed to add MCP server',
        dshNameInvalid: 'Use only letters, numbers, underscores, or hyphens (32 characters maximum)',
        clipboardInvalid: 'Clipboard does not contain a recognized MCP config',
        clipboardFailed: 'Failed to read clipboard',
        tabManual: 'Manual',
        tabBundle: 'Bundle (.mcpb)',
      },
      libraryView: {
        title: 'Add from Library',
        empty: 'No servers in library yet. Servers are saved automatically after a successful connection.',
        added: 'Added',
        addCount: 'Add {{count}} server',
        adding: 'Adding...',
        deleteButton: 'Delete',
        deleteTitle: 'Delete MCPs from Library?',
        deleteDescription: 'This will remove {{count}} selected server(s) from MCP library.',
        deleting: 'Deleting...',
        delete: 'Delete',
      },
      detail: {
        authTitle: 'Authorization Required',
        authDescription: 'This server requires OAuth authorization to connect.',
        authorizing: 'Authorizing...',
        authorize: 'Authorize',
        configuration: 'Configuration',
        edit: 'Edit',
        commandLabel: 'Command',
        argsLabel: 'Args',
        environmentLabel: 'Environment',
        urlLabel: 'URL',
        headersLabel: 'Headers',
        uninstallTitle: 'Uninstall',
        uninstallDescription: 'Remove this MCP server configuration. This cannot be undone.',
        confirmQuestion: 'Are you sure?',
        confirm: 'Confirm',
        uninstall: 'Uninstall Server',
        bundleBadge: 'Bundle v{{version}}',
        bundleReveal: 'Reveal',
      },
      bundle: {
        installButton: 'Install Bundle',
        dropToInstall: 'Drop .mcpb file to install',
        dropZoneTitle: 'Install from .mcpb Bundle',
        dropZoneHint: 'Drop a file here, or click to browse',
        notMcpbFile: 'Not a .mcpb file',
        installed: '{{name}} installed',
        dialogTitle: 'Install MCP Bundle',
        dialogDescription: 'Review what this bundle ships with, then choose where to install it.',
        readingBundle: 'Reading bundle…',
        cannotRead: 'Cannot read bundle',
        warningHeader: 'Heads Up',
        replaceExistingSameVersion: 'An installation already exists. Installing will reinstall it.',
        replaceExistingDifferentVersion: 'Replacing existing version {{version}}.',
        toolsSection: 'Tools',
        promptsSection: 'Prompts',
        toolsGenerated: '+ tools generated at runtime',
        scopeLabel: 'Install Scope',
        scopeUser: 'All Projects (User)',
        scopeProject: 'This Project Only',
        scopeHint: "Choose where this bundle's MCP server should be available.",
        configurationSection: 'Configuration',
        sensitiveBadge: 'Sensitive',
        requiredField: 'Required',
        cancel: 'Cancel',
        install: 'Install',
        installing: 'Installing…',
      },
    },
    plugins: {
      title: 'Plugins',
      subtitleClaude: 'Browse and manage Claude Code plugins',
      subtitleCodex: 'Connect plugins to let Codex work across your tools',
      tabPublic: 'Public',
      tabPersonal: 'Personal',
      directorySearchPlaceholder: 'Search plugins',
      unavailableNamed: '{{name}} is unavailable',
      installNamed: 'Install {{name}}',
      uninstallPlugin: 'Uninstall',
      pluginActions: '{{name}} actions',
      emptyPersonal: 'No personal plugins',
      emptyPersonalHint: 'Plugins you create or that are shared with you show up here.',
      emptyDirectory: 'No plugins to show',
      directoryError: 'Could not load plugins.',
      directorySignedOut: 'Sign in to Codex to browse plugins.',
      directoryExpired: 'Codex login expired. Open Codex to refresh it.',
      searching: 'Searching plugins…',
      loadMore: 'Load more plugins',
      remoteInstallUnavailable: 'Installing curated plugins on a remote node is not available yet.',
      remoteDirectoryHint: 'This remote project cannot search or install curated plugins yet.',
      tabMarketplace: 'Marketplaces',
      tabInstalled: 'Installed ({{count}})',
      emptyMarketplace: 'No marketplaces found',
      emptyMarketplaceHintClaude: 'Install a marketplace with: claude plugin marketplace add',
      emptyMarketplaceHintCodex: 'Install a marketplace with: codex marketplace add <source>',
      emptyInstalled: 'No plugins installed',
      emptyInstalledHintClaude: 'Browse the Marketplace to install Claude Code plugins',
      emptyInstalledHintCodex: 'Browse the Marketplace to install Codex plugins',
      updateAvailable: '{{count}} update(s) available',
      updateAll: 'Update All',
      updating: 'Updating...',
      update: 'Update',
      loading: 'Loading plugins…',
      searchPlaceholder: 'Search plugins...',
      searchNoMatch: 'No plugins match your search',
      marketplaceEmpty: 'No plugins in this marketplace',
      addMarketplace: 'Add Marketplace',
      addMarketplaceTitle: 'Add a Marketplace',
      addMarketplaceDesc: 'Connect a marketplace by GitHub repo, URL, or local path.',
      addMarketplaceSourceLabel: 'Source',
      addMarketplaceSourcePlaceholder: 'owner/repo, https://…, or /absolute/path',
      addMarketplaceSourceHint: 'Examples: anthropics/claude-plugins-official, https://example.com/marketplace.git, /Users/me/my-marketplace',
      addMarketplaceScopeLabel: 'Scope',
      removeMarketplace: 'Remove',
      removeMarketplaceTitle: 'Remove this marketplace?',
      removeMarketplaceDesc: 'This unregisters "{{name}}" from {{scope}} settings. Already-installed plugins from it remain installed.',
      add: 'Add',
      adding: 'Adding…',
      removing: 'Removing…',
      scope: {
        user: 'User',
        project: 'Project',
      },
      marketplaceScope: {
        user: 'User',
        project: 'Project',
        local: 'Local',
        official: 'Built-in',
      },
      detail: {
        apps: 'Apps',
        needsAuth: 'Needs Auth',
        install: 'Install',
        skills: 'Skills',
        disabled: 'Disabled',
        screenshots: 'Screenshots',
        overview: 'Overview',
        metadata: 'Metadata',
        capabilities: 'Capabilities',
        mcpServers: 'MCP Servers',
        links: 'Links',
        website: 'Website',
        privacy: 'Privacy',
        terms: 'Terms',
        starterPrompts: 'Starter Prompts',
        developer: 'Developer',
        category: 'Category',
        version: 'Version',
        byDeveloper: 'By {{name}}',
        noFiles: 'No resources in this plugin',
        selectResource: 'Select a resource to preview',
        emptyFolder: 'Empty Folder',
        referencedScripts: 'Referenced Scripts',
      },
      capability: {
        commands: 'Commands',
        agents: 'Agents',
        skills: 'Skills',
        hooks: 'Hooks',
        mod: 'Mod',
        mcp: 'MCP',
        other: 'Other',
      },
      modsActive: '{{count}} mod(s) active',
      toggleEnabled: 'Enable {{name}}',
      toggleFailed: 'Could not update {{name}}: {{error}}',
      installFailed: 'Could not install {{name}}: {{error}}',
      mods: {
        title: 'Mod Hooks',
        hooks: 'Hooks',
        calls: 'Calls',
        reviewing: 'Reading what this mod hooks…',
        unavailable: 'Claude Code could not report what this mod hooks.',
        toolApproval: 'Answers tool calls itself: it can run or block a tool without the approval prompt.',
        promptSubmit: 'Sees every prompt you send and can rewrite it.',
      },
      options: {
        title: 'Options',
        save: 'Save',
        saved: 'Plugin options saved',
        saveFailed: 'Could not save the plugin options: {{error}}',
        sensitive: 'Set in Claude Code: {{names}}',
      },
    },
    hooks: {
      title: 'Hooks',
      subtitle: 'Configure custom commands, prompts, or HTTP requests that fire on tool use, user submit, session lifecycle, and other events',
      add: 'Add Hook',
      empty: 'No hooks configured',
      emptyHint: 'Click "Add Hook" to create one. Hooks are stored in settings.json',
      applyNote: 'Changes apply to **new sessions** only. Currently running sessions are not affected.',
      entryCount_one: '{{count}} entry',
      entryCount_other: '{{count}} entries',
      deleteTitle: 'Delete this hook?',
      deleteDescription: 'This removes the hook from settings.json. Cannot be undone.',
      scope: {
        user: 'User',
        project: 'Project',
        local: 'Local',
      },
      types: {
        command: 'Command',
        prompt: 'Prompt',
        agent: 'Agent',
        http: 'HTTP',
        mcp_tool: 'MCP Tool',
      },
      editor: {
        titleNew: 'New Hook',
        titleEdit: 'Edit Hook',
        subtitle: 'Saves to settings.json at the chosen scope',
        advanced: 'Advanced',
        eventGroup: {
          common: 'Common',
          more: 'More',
        },
        fields: {
          scope: 'Scope',
          event: 'Event',
          matcher: 'Matcher',
          matcherHint: 'Permission rule syntax. Hook only fires when the tool call matches. e.g. Bash(git push *)',
          type: 'Type',
          command: 'Command',
          shell: 'Shell',
          shellAuto: 'Auto',
          async: 'Async',
          asyncHint: 'Run in background, do not block the main thread',
          asyncRewake: 'Async Rewake',
          asyncRewakeHint: 'Background run; exit code 2 wakes the model (implies async)',
          prompt: 'Prompt',
          promptHint: 'Use $ARGUMENTS as a placeholder for the hook input JSON',
          model: 'Model (Optional)',
          url: 'URL',
          headers: 'Headers (JSON)',
          headersHint: 'Reference env vars with $VAR_NAME (must be listed in allowedEnvVars)',
          allowedEnvVars: 'Allowed Env Vars',
          allowedEnvVarsHint: 'Comma-separated. Only these vars get interpolated into headers',
          mcpServer: 'MCP Server',
          mcpTool: 'Tool Name',
          mcpInput: 'Tool Input (JSON)',
          mcpInputHint: 'String values support ${path} interpolation (e.g. "${tool_input.file_path}")',
          ifHint: 'Permission-rule syntax for secondary filtering',
          timeout: 'Timeout (Seconds)',
          statusMessage: 'Status Message',
          once: 'Run Once',
          onceHint: 'Auto-removes from config after firing',
        },
      },
      errors: {
        commandRequired: 'Command is required',
        promptRequired: 'Prompt is required',
        urlRequired: 'URL is required',
        mcpToolRequired: 'Server and tool name are required',
        invalidTimeout: 'Timeout must be a positive number',
        headersJson: 'Headers must be a valid JSON object',
        toolInputJson: 'Tool input must be a valid JSON object',
      },
    },
    codexHooks: {
      title: 'Codex Hooks',
      subtitle: 'Hooks discovered by the Codex app-server for this project. Edit them by changing your Codex config or installed plugins.',
      readOnlyNote: 'Read-only view. To add or change Codex hooks, edit ~/.codex/ or the source plugin directly.',
      empty: 'No Codex hooks discovered',
      emptyHint: 'Hooks come from Codex config (~/.codex/config.toml) or installed plugins',
      source: {
        user: 'User',
        project: 'Project',
        managed: 'Managed',
        plugin: 'Plugin',
        unknown: 'Unknown',
      },
    },
    schedule: {
      label: 'Schedule',
      timePicker: 'Time Picker',
      simple: 'Simple',
      advanced: 'Advanced',
      preset: {
        once: 'once',
        hourly: 'hourly',
        daily: 'daily',
        weekly: 'weekly',
        monthly: 'monthly',
        manual: 'manual',
      },
      manual: 'Manual',
      dayOfMonth: 'Day {{days}}',
      addTime: 'Add Time',
      addCron: 'Add Cron',
      timesCount: '{{count}} Times',
      onceCount: '{{count}} Times',
      cronsCount: '{{count}} Crons',
      pickDate: 'Pick a date',
      atMinute: 'At minute',
      pastHour: 'past the hour',
      time: 'Time',
      cronExpression: 'Cron Expression',
      nextRuns: '→ Next: {{runs}}',
      days: {
        mon: 'Mon',
        tue: 'Tue',
        wed: 'Wed',
        thu: 'Thu',
        fri: 'Fri',
        sat: 'Sat',
        sun: 'Sun',
      },
    },
    automation: {
      editTitle: 'Edit Automation',
      createTitle: 'Create Automation',
      editDescription: 'Update scheduled task configuration',
      createDescription: 'Set up a scheduled task for this project',
      executionEnvironment: 'Execution Environment',
      environmentUnavailable: 'Unavailable',
      name: 'Name',
      namePlaceholder: 'Daily code review',
      provider: 'Provider',
      prompt: 'Prompt',
      promptPlaceholder: 'Describe what this automation should do, @ for files & folders, / for commands and skills',
      enabled: 'Enabled',
      enabledOn: 'Scheduler will run this automation',
      enabledOff: 'Paused — will not run on schedule',
      searchPlaceholder: 'Filter automations…',
      emptyList: 'No automations yet.',
      noMatches: 'No matching automations.',
      filterByStatus: 'Filter by status',
      webhookTrigger: 'Webhook',
      webhooksCount: '{{count}} Webhooks',
      triggersCount: '{{count}} Triggers',
      status: 'Status',
      deleteConfirmTitle: 'Delete “{{name}}”?',
      deleteConfirmDescription: 'This automation will be permanently removed and will no longer run on schedule.',
      webhookSectionTitle: 'Webhook',
      webhookUrl: 'Webhook URL',
      webhookUrlHint: 'Save to generate the link',
      copyWebhookUrl: 'Copy webhook URL',
      relayConnected: 'Relay connected',
      relayOffline: 'Relay offline',
      webhookRemoteUnconfigured: 'Remote control off',
      webhookRelayUnconfigured: 'Relay missing routing secret',
      webhookRelayUnsupported: 'Relay unsupported',
      webhookMintFailed: 'URL unavailable',
      webhookLocalIdHint: 'Local hook ID only — external requests cannot reach this URL',
      webhookScript: 'Verification & filter script',
      webhookScriptLines: '{{count}} lines',
      webhookEditScript: 'Edit script',
      webhookSaveScript: 'Save script',
      webhookMethods: 'Methods',
      webhookCooldownSeconds: 'Cooldown (s)',
      webhookConcurrency: 'Concurrency',
      webhookConcurrencySkip: 'Skip',
      webhookConcurrencyQueueLatest: 'Queue latest',
      webhookSecrets: 'Secrets',
      webhookSecretNamePlaceholder: 'SECRET_NAME',
      webhookSecretValuePlaceholder: 'Secret value',
      webhookAddSecret: 'Add secret',
      webhookGenerateSecret: 'Generate',
      webhookSaveSecret: 'Save',
      webhookDeleteSecret: 'Delete secret',
      webhookSecretNotConfigured: 'Not configured',
      webhookSecretInvalidName: 'Use UPPER_SNAKE_CASE (e.g. GITHUB_SECRET)',
      webhookSecretSaveFailed: 'Failed to save secret',
      webhookNotFound: 'Automation not found',
      webhookSaveFirstForSecrets: 'Create the automation first to generate or save encrypted secrets, or declare secret names below.',
      agentSettingsShow: 'Show agent settings',
      agentSettingsHide: 'Hide agent settings',
      select: 'Select',
      defaultValue: 'Default',
      fullAccess: 'Full Access',
      readOnly: 'Read-Only',
      approveForMe: 'Approve for Me',
      defaultDesc: 'Codex automatically runs commands in a sandbox',
      fullAccessDesc: 'Codex has full access over your computer (elevated risk)',
      readOnlyDesc: 'Codex can only read files; no edits or commands',
      approveForMeDesc: 'Codex reviews actions that need elevated permissions',
      model: 'Model',
      effort: 'Effort',
      permission: 'Permission',
      sandbox: 'Sandbox',
      reasoning: 'Reasoning',
      save: 'Save',
      create: 'Create',
      confirmCreate: 'Create Automation',
      defaultName: 'Automation',
      createdToast: 'Automation "{{name}}" created.',
      savedToast: 'Automation "{{name}}" saved.',
      deletedToast: 'Automation "{{name}}" deleted.',
      worktreeLazyHint: 'Worktree will be created when the automation runs',
      nextRun: 'Next run: {{time}}',
      runStartedToast: 'Started "{{name}}".',
    },
    remote: {
      title: 'Remote Control',
      subtitle: 'Allow a mobile device to monitor and control this SuperOne instance.',
      enableLabel: 'Allow Control',
      enableDescription: 'Expose this device for remote pairing',
      pairNewDevice: 'Pair New Device',
      pairNewPhone: 'Pair New Phone',
      pairNewDesktop: 'Pair New Desktop',
      stepScan: 'Scan with the SuperOne app on your phone.',
      stepCode: 'Enter the 6-digit code shown on your phone',
      copyLink: 'Copy Pairing Link',
      linkCopied: 'Pairing link copied',
      codePrompt: 'Enter the 6-digit code shown on your phone',
      deviceNameLabel: 'Device name',
      deviceNameHint: 'Shown on this computer. You can change it.',
      confirming: 'Confirming…',
      confirm: 'Confirm',
      codeError: 'Incorrect code. Please check your phone and try again.',
      sessionExpired: 'Pairing session expired. Please try again.',
      alreadyPaired: '{{name}} is already paired with this device.',
      paired: 'Paired Devices',
      noPaired: 'No paired devices.',
      online: 'Online',
      lastSeen: 'Last seen {{date}}',
      neverConnected: 'Never connected',
      needsRepair: 'Re-pair Required',
      needsRepairHint: 'Paired before a security update. Remove it, then pair this phone again from Pair New Phone.',
      remove: 'Remove',
      customRelay: 'Custom Relay Server',
      deployCloudflare: 'Deploy to Cloudflare',
      checking: 'Checking…',
      test: 'Test',
      relayConnected: 'Connected',
      relayUnreachable: 'Unreachable',
      relayHint: 'Override the default relay with your own Cloudflare Workers deployment. Leave empty to use the built-in relay.',
      statusRelay: 'Relay',
      statusLan: 'LAN',
      statusLanActive: 'Active',
      statusLanInactive: 'Inactive',
      statusRelayConnected: 'Connected',
      statusRelayDisconnected: 'Disconnected',
    },
    apps: {
      title: 'Mini Apps',
      loading: 'Loading...',
      empty: 'No mini apps installed',
      emptyHint: 'Drop .s1app files in the sidebar to install',
      noTools: 'No tools',
      toolCount_one: '{{count}} tool',
      toolCount_other: '{{count}} tools',
      sections: { personal: 'Personal', project: 'Project' },
      preapprovalTitle: 'Tool Pre-approval',
      preapprovalDescription: 'Enabled tools skip permission prompts when the agent uses them.',
      noAppTools: 'This app has no tools.',
      permissions: 'Permissions',
      uninstallTitle: 'Uninstall',
      uninstallDescription: 'Remove this app and all its data. This cannot be undone.',
      uninstallDevDescription: 'Unregister this dev app and remove its data. Your source code stays on disk.',
      confirmQuestion: 'Are you sure?',
      confirm: 'Confirm',
      uninstall: 'Uninstall App',
      uninstalled: 'Uninstalled {{name}}',
      uninstallFailed: 'Uninstall failed',
      authorBy: 'by {{name}}',
      readOnly: 'Read Only',
      readWrite: 'Read & Write',
      network: 'Network',
      dropHint: {
        left: 'Split left',
        right: 'Split right',
        top: 'Split up',
        bottom: 'Split down',
        center: 'Open here',
      },
    },
    devAppLibrary: {
      toggleButton: 'Dev Apps',
      title: 'Dev Apps',
      addNew: 'Add Dev App…',
      loading: 'Loading…',
      empty: 'No dev apps registered yet',
      emptyHint: 'Use “Add Dev App…” to register a source directory, or run miniapp_dev_register from an agent.',
      added: 'Added {{name}} to Dev Apps',
      addFailed: 'Failed to add dev app',
      installedHere: 'installed',
      missingBadge: 'missing',
      orphanBadge: 'unlinked',
      installScopeUser: 'User',
      installScopeProject: 'In {{name}}',
      revealSource: 'Reveal Source in Finder',
      installTo: 'Install To',
      scopeUser: 'User (All Projects)',
      scopeProject: 'Project: {{name}}',
      scopeProjectNone: 'Project (None Open)',
      installCount: 'Install {{count}}',
      installing: 'Installing…',
      installedCount: 'Installed {{count}} dev app(s)',
      noProjectSelected: 'Open a project first to install at project scope',
      removeButton: 'Remove {{count}}',
      removeTitle: 'Remove from Dev Apps',
      removeDescription: 'Remove {{count}} entry from the dev registry? Source files stay on disk.',
      removeCascadeLabel: 'Also uninstall .s1-dev.json pointers from all scopes',
      remove: 'Remove',
      removing: 'Removing…',
      removedCount: 'Removed {{count}} entry(s)',
    },
  },
  widget: {
    save: {
      title: 'Save as template',
      updateTitle: 'Update template',
      description: 'Saved templates can be re-rendered later without regenerating the code.',
      namePlaceholder: 'Template name',
      descriptionPlaceholder: 'When should this be reused?',
      scopeProject: 'Project',
      scopeUser: 'Personal',
      scopeProjectHint: 'Stored in the project and shareable through git.',
      scopeUserHint: 'Available in every project on this machine.',
      staticHint: 'Saved without a data schema, so it will re-render exactly as shown.',
      confirm: 'Save',
      saved: 'Saved template "{{id}}"',
      failed: 'Could not save template: {{error}}',
    },
  },
  mcpApp: {
    removeContext: 'Remove Context',
    contextFields_one: '{{count}} field',
    contextFields_other: '{{count}} fields',
    loading: 'Loading app…',
    activate: 'Activate',
    activateHint: 'Restored from history. Activate to reconnect and reload the App.',
    activateToLoad: 'Activate to load this app.',
    activateTooltip: 'Activate to reconnect and reload',
    loadFailed: 'Could not load the app: {{error}}',
    resultOverLimit: 'The initial result ({{size}}) is over the host limit, so the App was not opened. The server should return only what the View needs and let it load the rest.',
    authRequired: 'Sign in to {{server}} on the desktop, then retry.',
    retry: 'Retry',
    reloaded: 'This app opened a new page and was stopped.',
    restart: 'Restart',
    unknownOutcome: 'The result of the last action is unknown. It was not retried.',
    toolDetails: 'Tool Details',
    openInPanel: 'Open in Panel',
    deny: 'Deny',
    sendMessage: '{{server}} wants to send this message',
    nonTextBlocks: 'Plus {{count}} non-text attachments',
    send: 'Send',
    restored: 'This View is not connected. Activate to reload it.',
    authenticate: 'Sign In',
    revoked: 'The App navigated away. Restart to open a new secure View.',
    unknown: 'The tool may have completed, but its outcome is unknown. Check the server before submitting it again.',
    approveMessage: 'Send Message to This Session',
    approveNewMessage: 'Send message to a new conversation',
    newConversation: 'Create a new conversation in this project, switch to it, and send this message.',
    nonText: 'Includes {{count}} non-text content blocks.',
    approveOpenFile: 'Open File Outside This Project',
    downloadMessage: '{{server}} wants to save “{{name}}”.',
    allow: 'Allow Once',
    inline: 'Return to Chat',
    fullscreen: 'Fullscreen',
    pip: 'Picture in Picture',
    shownInPanel: 'Showing in the Activity panel.',
    shownInPip: 'Showing in picture-in-picture.',
    openWith: 'Open With',
    superOnePreview: 'SuperOne Preview',
    openWithApp: 'Open with {{app}}',
    openFileFailed: 'Could not open {{name}}: {{error}}',
    fullscreenOnly: 'This App opens in fullscreen.',
    closed: 'The App closed its View.',
    approveAppTool: 'Run App Tool',
    alwaysAllow: 'Always Allow',
    appToolPrompt: 'The agent wants to run “{{tool}}” in {{server}}.',
    readOnlyBadge: 'Read-Only',
    destructiveBadge: 'Destructive',
    openWorldBadge: 'External',
    idempotentBadge: 'Idempotent',
    schemaUnverified: 'Input schema exceeds validation limits; one-time approval only.',
    openApp: 'Open App',
    openAppFailed: 'Could not open {{app}}: {{error}}',
    noEntrypointApps: 'No MCP Apps available in this session.',
    discoverApps: 'Refresh MCP Apps',
    incompleteApps: 'Some MCP servers did not respond.',
    mcpAppsSection: 'MCP Apps',
  },
  generatedMedia: {
    title: 'Generated Media',
    list: 'Media List',
    previous: 'Previous Media',
    next: 'Next Media',
    item: 'Result {{number}}',
    image: 'Image',
    video: 'Video',
    pending: 'Generating…',
    unavailable: 'Preview Unavailable',
    openImage: 'Open Image',
  },
  beforeAfter: {
    title: 'Before / After',
    before: 'Before',
    after: 'After',
    sliderLabel: 'Compare before and after images',
    expand: 'Full Screen Comparison',
    close: 'Close Comparison',
    loading: 'Loading images…',
    unavailable: 'Comparison Unavailable',
    loadImages: 'Load Images',
  },
  mediaPlayer: {
    play: 'Play',
    pause: 'Pause',
    seek: 'Seek',
    mute: 'Mute',
    unmute: 'Unmute',
    volume: 'Volume',
    moreOptions: 'More Options',
    playbackSpeed: 'Playback Speed',
    normalSpeed: 'Normal',
    enterFullscreen: 'Full Screen',
    exitFullscreen: 'Exit Full Screen',
    showLyrics: 'Show Lyrics',
    hideLyrics: 'Hide Lyrics',
    untitledAudio: 'Audio',
    pathCopied: 'Path copied',
    addFrameToChat: 'Add Frame to Chat',
    frameCaptureFailed: 'Could not capture video frame',
  },
  filePreview: {
    loadFailed: 'Could not read this file',
    loadFailedHint: 'It may have been moved or deleted, or the remote node is unreachable.',
    tooLarge: 'File too large to preview',
    binary: 'Binary file — preview not supported',
    readOnly: 'Read Only',
    revertChange: 'Revert Change',
    diffAdded: 'Added Lines',
    diffModified: 'Modified Lines',
    diffDeleted: 'Deleted Lines',
    office: {
      loading: 'Loading document…',
      failed: 'This document could not be opened.',
      zoomIn: 'Zoom In',
      zoomOut: 'Zoom Out',
      fitWidth: 'Fit Width',
      fitPage: 'Fit Page',
      resetZoom: 'Reset Zoom',
      previousSlide: 'Previous Slide',
      nextSlide: 'Next Slide',
      goToSlide: 'Go to Slide {{number}}',
      thumbnails: 'Slide thumbnails',
      slideCount: '{{current}} / {{count}}',
      sheetCount: '{{count}} sheets',
      oneSheet: '1 sheet',
      save: 'Save',
      saving: 'Saving…',
      saveFailed: 'This document could not be saved.',
      undo: 'Undo',
      redo: 'Redo',
      bold: 'Bold',
      italic: 'Italic',
      underline: 'Underline',
      previewOnly: 'Preview only',
    },
  },
  tooltips: {
    toggleSidebar: 'Toggle Sidebar',
    minimizeWindow: 'Minimize',
    maximizeWindow: 'Maximize',
    restoreWindow: 'Restore',
    closeWindow: 'Close',
    moveChatLeft: 'Move Chat to Left',
    moveChatRight: 'Move Chat to Right',
    toggleActivityPanel: 'Toggle Activity Panel',
    toggleBotPanel: 'Toggle Bot Panel',
    maximizeActivityPanel: 'Maximize Activity Panel',
    restoreActivityPanel: 'Restore Activity Panel',
    muteTab: 'Mute Tab',
    unmuteTab: 'Unmute Tab',
    toggleTerminal: 'Toggle Terminal',
    closeBrowser: 'Close browser',
    closeMiniApp: 'Close mini-app',
    returnToPanel: 'Return to panel',
    expandToPlainText: 'Expand to plain text',
    expandView: 'Expand',
    collapseView: 'Collapse',
    save: 'Save ({{shortcut}})',
    newAutomation: 'New Automation',
    newSession: 'New Session',
    folderNotFound: 'Folder not found: {{path}}',
    rewind: 'Rewind',
    fork: 'Fork from here',
    collapsePermission: 'Collapse permission request (<kbd>space</kbd> to toggle)',
    worktree: 'Worktree',
    local: 'Local',
    createWorktreeFrom: 'Create worktree from {{branch}}',
    mermaidPreview: 'Preview',
    mermaidSource: 'Source',
    copyCode: 'Copy Code',
    runBash: 'Run Shell',
    runBashNeedsProject: 'Open a project to run this command',
    runBashIncomplete: 'Wait for the code block to finish',
    copyImage: 'Copy Image',
    copyTable: 'Copy Table',
    transposeTable: 'Transpose Table',
    restoreTable: 'Original Layout',
    expand: 'Expand',
    fastMode: 'Fast mode: {{state}}',
    ultracode: 'Ultracode: dynamic workflows on every task',
    ultracodeHint: 'Use dynamic workflows on every task in this session.',
    selectModel: 'Select Model',
    thinkingEffort: 'Thinking Effort',
    effortFromEnv: 'Effort level is set by provider environment (CLAUDE_CODE_EFFORT_LEVEL)',
    reasoningEffort: 'Reasoning Effort',
    exitPlanMode: 'Exit plan mode',
    reload: 'Reload',
    openDevTools: 'Open DevTools',
    devTools: 'DevTools',
    saveAsHtml: 'Save as HTML',
    copyPlan: 'Copy plan',
    close: 'Close',
    fullscreen: 'Fullscreen',
    unsavedChanges: 'Unsaved changes',
    maximize: 'Maximize',
    sessionGrid: 'Session grid',
  },
  usageGauge: {
    claudeTitle: 'Claude Usage',
    refreshUsage: 'Refresh Usage',
    codexTitle: 'Codex Usage',
    windowFallback: 'Usage',
    noUsageInfo: 'No usage information available',
    switchAccount: 'Switch Subscription Account',
    allAccounts: 'Subscriptions',
    accountCount: '{{n}} accounts',
    currentSession: 'Current',
    otherAccount: 'Viewing',
    fiveHours: '5 Hours',
    weekly: 'Weekly',
    percentLeft: '{{percent}}% left',
    resetsSoon: 'resets soon',
    resetsIn: 'resets in {{time}}',
    extraUsage: 'Extra usage',
    creditBalance: 'Credit balance',
    resetCredits: 'Reset credits',
    resetCreditDefault: 'Reset credit',
    resetCreditExpires: 'Expires {{date}}',
    resetNow: 'Reset now',
    resetting: 'Resetting…',
    lifetimeTokens: 'Lifetime tokens',
    peakDaily: 'Peak daily',
    streak: 'Streak',
    threadTokens: 'Thread Tokens',
    estimatedCredits: 'Estimated Credits',
    updating: 'Updating…',
    updatedJustNow: 'Updated just now',
    updatedMinutesAgo: 'Updated {{n}}m ago',
    updatedHoursAgo: 'Updated {{n}}h ago',
    updatedDaysAgo: 'Updated {{n}}d ago',
    forecast: {
      safe: 'At the recent pace, usage should last until reset',
      eta: 'Runs out in about {{time}}',
      learning: 'Not enough recent usage to estimate yet',
      idle: 'No recent consumption; estimate paused',
      stale: 'Usage is out of date; refresh to estimate',
      exhausted: 'Included quota used up',
      warning: 'Quota may run out before reset',
    },
    rateLimit: {
      approaching: 'Approaching rate limit',
      limited: 'Rate limited',
      percentUsed: '{{percent}}% used',
      resetsAt: 'resets at {{time}}',
    },
    toast: {
      reset: 'Rate limit reset',
      nothingToReset: 'No active rate limit to reset',
      noCredit: 'No reset credits available',
      alreadyRedeemed: 'This reset was already redeemed',
      unknown: 'Reset failed',
    },
  },
  storageSettings: {
    title: 'Storage',
    description: 'See what SuperOne keeps on this computer, and remove what you no longer need.',
    unreadable: 'Storage usage could not be read.',
    optimizeFailed: 'Optimize stopped before it finished. The sizes above are the latest reading.',
    reveal: 'Reveal',
    clear: 'Clear',
    clearUnused: 'Clear Unused',
    compact: 'Compact',
    compacting: 'Compacting…',
    confirmTitle: 'Delete this data?',
    compactResult: 'Removed {{rows}} events and freed {{bytes}}.',
    vacuumSkipped: 'Removed {{rows}} events ({{bytes}}). Not enough free disk space to shrink the file.',
    eventRows: '{{count}} events.',
    lastCompact: 'Last compacted {{when}}, freed {{bytes}}.',
    unused: '{{bytes}} unused.',
    totalLabel: 'On This Computer',
    optimizableSpace: 'Optimizable',
    occupiedSpace: 'Total',
    optimize: 'Optimize',
    optimizing: 'Optimizing…',
    optimizeFreed: 'Freed {{bytes}}.',
    optimizeResult: 'Freed {{bytes}}. Removed {{rows}} events and freed {{eventBytes}} from the event log.',
    optimizeVacuumSkipped: 'Freed {{bytes}}. Removed {{rows}} events ({{eventBytes}}). Not enough free disk space to shrink the event log.',
    sections: {
      database: 'Database',
      browser: 'Built-in Browser',
      node: 'Remote Node',
      sync: 'Session Files',
      cache: 'Cache and Logs',
      runtimes: 'Runtimes',
    },
    retiredAntigravity: 'Older managed runtime. This version uses the agy CLI, so this whole directory can be removed.',
    worktrees: {
      section: 'Worktrees',
      measuring: 'Measuring worktrees…',
      unreadable: 'Worktree usage could not be read.',
      empty: 'SuperOne has not created any worktrees on this computer.',
      inUse: 'In Use',
      inUseDescription_one: '{{count}} worktree that a session still uses. Delete that session to free it.',
      inUseDescription_other: '{{count}} worktrees that sessions still use. Delete those sessions to free them.',
      botCheckouts: 'Checkouts of {{name}}',
      botCheckoutsDescription_one: '{{count}} checkout the bot manages in its home. Ask the bot to remove it.',
      botCheckoutsDescription_other: '{{count}} checkouts the bot manages in its home. Ask the bot to remove them.',
      detached: 'Detached',
      uncommitted: 'uncommitted changes',
      remove: 'Remove',
      removeUnused: 'Remove Unused',
      removed_one: 'Removed {{count}} worktree and freed {{bytes}}.',
      removed_other: 'Removed {{count}} worktrees and freed {{bytes}}.',
      removeFailed_one: '{{count}} worktree could not be removed. Freed {{bytes}}.',
      removeFailed_other: '{{count}} worktrees could not be removed. Freed {{bytes}}.',
      confirmTitle_one: 'Remove this worktree?',
      confirmTitle_other: 'Remove {{count}} worktrees?',
      confirm: 'No session uses this. Removing frees {{bytes}}. Branches and commits stay in the repository.',
      confirmDirty: 'This worktree has uncommitted changes that will be lost. Branches and commits stay in the repository.',
    },
    archivedProjects: {
      section: 'Removed Projects',
      loading: 'Loading removed projects…',
      unreadable: 'Removed project history could not be read.',
      empty: 'No removed projects with retained chat history.',
      sessionsCount: '{{sessions}} sessions · {{messages}} messages',
      purgeAll: 'Clear All',
      purgeOne: 'Delete History',
      purged_one: 'Cleared chat history for {{count}} removed project.',
      purged_other: 'Cleared chat history for {{count}} removed projects.',
      confirmTitle_one: 'Delete history for {{count}} removed project?',
      confirmTitle_other: 'Delete history for {{count}} removed projects?',
      confirm: 'This permanently deletes all chat sessions and messages retained for the selected removed projects. Your project files on disk are not affected.',
    },
    categories: {
      chatDatabase: { label: 'Chat Database', description: 'Sessions, messages, and Cursor resume state. These files are never deleted from here.' },
      backup: { label: 'Backup', description: 'Copies of the chat database kept during schema upgrades. Safe to remove once SuperOne has started.' },
      recoveryLeftovers: { label: 'Recovery Files', description: 'Databases set aside because they were corrupt or from a newer build.' },
      browserHttpCache: { label: 'HTTP Cache', description: 'Cached responses from the built-in browser.' },
      browserCodeCache: { label: 'Code Cache', description: 'Compiled scripts from the built-in browser.' },
      browserSiteData: { label: 'Site Data', description: 'Site storage, including offline data. Clearing it signs you out of those sites.' },
      nodeEventLog: { label: 'Event Log', description: 'History other devices use to catch up. Compacting keeps messages and drops what the checkpoint already stored.' },
      syncAttachments: { label: 'Attachments', description: 'Attachment originals saved for local and synced sessions. Clearing them breaks those images and files in chat.' },
      syncMedia: { label: 'Generated Media', description: 'Images and other media generated in local and synced sessions. Clearing them breaks those previews in chat.' },
      appCache: { label: 'App Cache', description: 'The app\'s own cache and compiled scripts, not the built-in browser. The GPU cache stays while SuperOne is open.' },
      cursorSdk: { label: 'Cursor', description: 'Resume state for Cursor sessions. Revealed here, not deleted.' },
      harnessRuntimes: { label: 'Harness Runtimes', description: 'Installed harness copies. Only versions nothing is using can be removed.' },
      logs: { label: 'Logs', description: 'Diagnostic logs. Clearing them leaves less to inspect later.' },
    },
    confirms: {
      deleteBackups: 'This deletes every chat backup, including the restore point from the last upgrade. The database you are using stays.',
      deleteLeftovers: 'This deletes databases that were set aside as corrupt or from a newer build.',
      clearSiteData: 'This clears site storage in the built-in browser and signs you out of those sites.',
      clearSyncAttachments: 'This deletes attachment originals saved for local and synced sessions. Chat messages that use them will no longer open those files.',
      clearSyncMedia: 'This deletes generated images and media for local and synced sessions. Chat messages that use them will no longer show those files.',
      clearUnusedHarness: 'This deletes harness copies that no installed harness is using. The current copy stays.',
      clearRetiredAntigravity: 'This deletes the leftover Antigravity runtime from an older build. The agy CLI on this machine stays.',
      clearLogs: 'This clears the logs. Later troubleshooting will have less to look at.',
    },
  },
  review: {
    title: 'Review',
    scopes: {
      turn: 'Turn',
      session: 'Session',
      workspace: 'Workspace',
      uncommitted: 'Uncommitted',
      unstaged: 'Unstaged',
      staged: 'Staged',
      committed: 'Committed',
      branch: 'Branch',
    },
    layout: {
      auto: 'Diff layout: Auto (click to switch)',
      autoLabel: 'Auto',
      split: 'Diff layout: Split (click to switch)',
      unified: 'Diff layout: Unified (click to switch)',
      toggleFiles: 'Toggle file list',
    },
    preparing: 'Preparing review…',
    loadingPatch: 'Loading changes…',
    prevSection: 'Previous section',
    nextSection: 'Next section',
    section: 'Section {{page}}',
    binaryMetadata: 'Binary file · metadata only',
    turnLabel: 'Turn {{index}}',
    filesCount: '{{count}} files',
    filesCountOne: '1 file',
    filterFiles: 'Filter files…',
    noFilesMatch: 'No files match filter',
    empty: {
      turn: 'No code changes recorded in this turn',
      noTurns: 'No turns in this session yet',
      session: 'No code changes in this conversation yet',
      workspace: 'Working tree is clean',
      notRepo: 'Current workspace is not a Git repository',
      selectFile: 'Select a file to inspect its diff',
      binaryFile: 'Binary file changed',
      emptyPatch: 'No textual diff available for this file',
    },
    badges: {
      concurrent: 'Concurrent edits · attribution uncertain',
      toolFallback: 'Partial tracking',
      staged: 'Staged',
      unstaged: 'Unstaged',
      untracked: 'Untracked',
    },
    actions: {
      refresh: 'Refresh',
      openFile: 'Open file',
      expandAll: 'Expand all diffs',
      collapseAll: 'Collapse all diffs',
      wordWrap: 'Toggle word wrap',
      richPreview: 'Rich Preview',
      addComment: 'Add comment',
      commentPlaceholder: 'Write a review comment for the agent…',
      saveComment: 'Save comment',
      cancel: 'Cancel',
      edit: 'Edit',
      delete: 'Delete',
      sendComments: 'Send comments ({{count}})',
      commentsQueued: '{{count}} comments in composer',
      confirm: 'Confirm',
    },
    lsp: {
      cmdClickHint: 'Cmd+Click to jump to definition',
      ctrlClickHint: 'Ctrl+Click to jump to definition',
      noDefinition: 'No definition found',
      loadingHover: 'Loading documentation…',
    },
    error: {
      loadFailed: 'Failed to load review diff',
      retry: 'Retry',
    },
  },
  globalSearch: {
    title: 'Global Search',
    triggerLabel: 'Search',
    triggerPlaceholder: 'Search…',
    placeholder: 'Search everything…',
    clear: 'Clear search',
    noResults: 'No matching results found',
    emptyHint: 'Type to search sessions, files, folders, and settings',
    searchEnvironment: 'Search Environment',
    searchTag: 'Search sessions tagged "{{tag}}"',
    scopes: {
      all: 'All',
      sessions: 'Sessions',
      files: 'Files',
      settings: 'Settings',
      bots: 'Bots',
    },
    filters: {
      allEnvironments: 'All Environments',
      allProjects: 'All Projects',
      currentProject: 'Current Project',
      smartScope: 'Default Scope',
      clearEnvironment: 'Clear environment filter',
      clearProject: 'Clear project filter',
      selectedCount: '{{count}} selected',
      activeFilters: 'Filters',
      expandBadgeHint: 'Press → to open filters',
      clear: 'Clear',
      clearAll: 'Clear all',
      currentTag: 'Current',
      selectedTab: 'Selected',
      emptySelected: 'No filters selected',
      emptySelectedHint: 'Press → or Tab to browse environments or projects',
      emptyGroup: 'No available items',
    },
    help: {
      envOption: 'Filter by environment (comma-separated)',
      projectOption: 'Filter by project (comma-separated)',
      exampleEnv: 'Search "auth" on this machine',
      exampleProject: 'Search "route" in multiple projects',
      exampleCombined: 'Combine environment and project filters',
    },
    completion: {
      flags: 'Filters',
      environments: 'Environments',
      projects: 'Projects',
      envFlagHint: 'Filter by environment',
      projectFlagHint: 'Filter by project',
    },
    groups: {
      recentSessions: 'Recent Sessions',
      sessions: 'Sessions',
      sessionContent: 'Session Messages',
      files: 'Files & Folders',
      bots: 'Bots & Rooms',
      botMessages: 'Bot Messages',
      settings: 'Settings',
    },
    hints: {
      navigate: 'Navigate',
      open: 'Open',
      switchScope: 'Switch Tab',
      close: 'Close',
      complete: 'Complete',
      dismiss: 'Back',
      enterFilter: 'Filters',
      toggleFilter: 'Select',
      removeFilter: 'Remove',
      switchFilterGroup: 'Switch Group',
      exitFilter: 'Back',
    },
  },
  webhooks: {
    title: 'Webhooks',
    defaultName: 'New Webhook',
    searchPlaceholder: 'Filter webhooks…',
    automationsColumn: 'Automations',
    emptyList: 'No webhooks yet. Create one to expose a programmable HTTP endpoint.',
    noMatches: 'No matching webhooks.',
    sourceMissing: 'Source missing',
    scriptOnly: 'Script only',
    automationCount: '{{count}} automation(s)',
    automationsCount: '{{count}} Automations',
    automationsTitle: 'Automations',
    automationsLabel: 'Automations',
    noTargetsShort: 'None',
    removeAutomation: 'Remove automation',
    addAutomation: 'Add automation',
    addTargetShort: 'Add',
    searchAutomations: 'Search automations…',
    noAvailableAutomations: 'No available automations.',
    openFolder: 'Open folder',
    handlerEmpty: 'Handler is empty.',
    nameLabel: 'Name',
    namePlaceholder: 'Webhook name',
    toggleEnabled: 'Enable webhook',
    secretConfiguredRemote: 'Configured on host',
    deleteConfirmTitle: 'Unlink "{{name}}"?',
    deleteConfirmDescription: 'This revokes the endpoint URL and deletes its secrets. Project files stay where they are.',
    descriptionLabel: 'Description',
    descriptionPlaceholder: 'Optional description…',
    rotateUrl: 'Rotate URL',
    rotateUrlTooltip: 'Rotate URL (revokes previous URL)',
    rotateUrlConfirmTitle: 'Rotate URL for "{{name}}"?',
    rotateUrlConfirmDescription: 'This immediately revokes the current URL and generates a new one. Any external service calling this webhook must be reconfigured to use the new URL.',
    timeoutMs: 'Timeout (ms)',
    tabScripts: 'Scripts',
    tabHandler: 'Handler',
    tabTests: 'Tests',
    tabLogs: 'Logs',
    handlerTitle: 'Request Handler',
    saveScript: 'Save script',
    saveFileFailed: 'Failed to save file.',
    unpublishedChanges: 'Unsaved changes',
    fileHint: 'File edits remain drafts until you click Save in this panel to deploy them. The worker evaluates it as JavaScript, so relative imports are not available yet.',
    noSecrets: 'None',
    removeSecretName: 'Remove secret',
    clearSecret: 'Clear value',
    addSecret: 'Add secret',
    dryRunTitle: 'Dry-Run Test (simulated triggers)',
    runTest: 'Run Test',
    headersJsonLabel: 'Headers (JSON)',
    bodyLabel: 'Body',
    headersMustBeObject: 'Headers must be a JSON object',
    invalidHeadersJson: 'Invalid headers JSON',
    httpErrorStatus: 'Error (HTTP {{status}})',
    responseBody: 'Response Body',
    simulatedTriggers: 'Simulated Triggers ({{count}})',
    consoleLogs: 'Console Logs',
    logsTitle: 'Recent Logs',
    noLogs: 'No execution logs recorded yet.',
    logRequest: 'Request',
    logResponse: 'Handler Output',
    logHeaders: 'Headers',
    logResponseHeaders: 'Headers',
    logQuery: 'Query',
    logBody: 'Body',
    logEmptyBody: '(empty)',
    logReason: 'Reason',
    logTriggeredTargets: 'Triggered Targets',
    loadingMoreLogs: 'Loading more logs…',
    verificationTitle: 'Request Verification',
    verifierPresetLabel: 'Verification preset',
    verifierSecret: 'Secret',
    selectSecret: 'Select secret',
    verifierHeader: 'Header',
    verifierHeaderHint: 'Header: {{header}}',
    verifierPrefix: 'Prefix',
    verifierEncoding: 'Encoding',
    verifierTolerance: 'Tolerance (s)',
    verifierEmpty: 'Save to generate verifier.mjs.',
    verifierFileHint: 'Verifier runs before the handler with access to ctx.secrets and ctx.crypto. Return { ok: true } to allow or { ok: false } to reject.',
    verifierPreset: {
      none: 'No Verification',
      github: 'GitHub (HMAC-SHA256)',
      stripe: 'Stripe (stripe-signature)',
      slack: 'Slack (x-slack-signature)',
      shopify: 'Shopify (HMAC-SHA256)',
      linear: 'Linear (linear-signature)',
      'standard-webhook': 'Standard Webhook',
      bearer: 'Bearer Token',
      'header-token': 'Header Token',
      'hmac-sha256': 'Custom HMAC-SHA256',
      custom: 'Custom Script (verifier.mjs)',
    },
  },
}
