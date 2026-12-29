/** `settings.permission` namespace dictionaries (the Permission row's copy). */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'mode.readOnly': '只读',
  'mode.workspaceWrite': '工作区写入',
  'mode.fullAccess': '完全访问',
  'title': '权限',
  'description': '选择新会话的默认权限模式',
  'loading': '加载中',
  'unavailable': '不可用',
  'confirm.title': '确认启用完全访问？',
  'confirm.description': '启用完全访问后，新会话将减少确认步骤，并且可以直接执行更多操作，包括敏感操作、文件修改或外部命令。仅建议在你信任后续任务时使用。',
  'confirm.acknowledge': '我已了解风险，并愿意继续',
  'confirm.cancel': '取消',
  'confirm.enable': '启用完全访问',
} satisfies Record<string, string>

/** The settings.permission namespace key union. */
export type PermissionSettingsKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'mode.readOnly': 'Read Only',
  'mode.workspaceWrite': 'Workspace Write',
  'mode.fullAccess': 'Full access',
  'title': 'Permission',
  'description': 'Choose the default permission mode for new sessions',
  'loading': 'Loading',
  'unavailable': 'Unavailable',
  'confirm.title': 'Enable Full access?',
  'confirm.description': 'Full access lets new sessions reduce confirmation steps and perform more actions directly, including sensitive operations, file changes, or external commands. Only use it when you trust subsequent tasks.',
  'confirm.acknowledge': 'I understand the risks and want to continue',
  'confirm.cancel': 'Cancel',
  'confirm.enable': 'Enable Full access',
} satisfies Record<PermissionSettingsKey, string>


/** Spanish dictionary for the default-permission settings row. */
export const es = {
  'mode.readOnly': 'Solo lectura',
  'mode.workspaceWrite': 'Escritura en el espacio de trabajo',
  'mode.fullAccess': 'Acceso completo',
  'title': 'Permisos',
  'description': 'Elige el modo de permisos predeterminado para las sesiones nuevas',
  'loading': 'Cargando',
  'unavailable': 'No disponible',
  'confirm.title': '¿Activar acceso completo?',
  'confirm.description': 'El acceso completo permite que las sesiones nuevas reduzcan los pasos de confirmación y ejecuten más acciones directamente, incluidas operaciones sensibles, cambios de archivos o comandos externos. Úsalo solo cuando confíes en las tareas posteriores.',
  'confirm.acknowledge': 'Entiendo los riesgos y quiero continuar',
  'confirm.cancel': 'Cancelar',
  'confirm.enable': 'Activar acceso completo',
} satisfies Record<PermissionSettingsKey, string>

/** Simplified Chinese dictionary for the current-session popup gate. */
export const accessZh = {
  'mode.readOnly': '只读',
  'mode.workspaceWrite': '工作区写入',
  'mode.fullAccess': '完全访问',
  'confirm.title': '确认启用完全访问？',
  'confirm.description': '启用完全访问后，agent 将减少确认步骤，并且可以直接执行更多操作，包括敏感操作、文件修改或外部命令。仅建议在你信任当前任务时使用。',
  'confirm.acknowledge': '我已了解风险，并愿意继续',
  'confirm.cancel': '取消',
  'confirm.enable': '启用完全访问',
} satisfies Record<string, string>

/** Current-session popup-gate key union. */
export type PermissionAccessKey = keyof typeof accessZh

/** English dictionary for the current-session popup gate. */
export const accessEn = {
  'mode.readOnly': 'Read Only',
  'mode.workspaceWrite': 'Workspace Write',
  'mode.fullAccess': 'Full access',
  'confirm.title': 'Enable Full access?',
  'confirm.description': 'Full access reduces confirmation steps and lets the agent perform more actions directly, including sensitive operations, file changes, or external commands. Only use it when you trust the current task.',
  'confirm.acknowledge': 'I understand the risks and want to continue',
  'confirm.cancel': 'Cancel',
  'confirm.enable': 'Enable Full access',
} satisfies Record<PermissionAccessKey, string>


/** Spanish dictionary for the current-session popup gate. */
export const accessEs = {
  'mode.readOnly': 'Solo lectura',
  'mode.workspaceWrite': 'Escritura en el espacio de trabajo',
  'mode.fullAccess': 'Acceso completo',
  'confirm.title': '¿Activar acceso completo?',
  'confirm.description': 'El acceso completo reduce los pasos de confirmación y permite que el agente ejecute más acciones directamente, incluidas operaciones sensibles, cambios de archivos o comandos externos. Úsalo solo cuando confíes en la tarea actual.',
  'confirm.acknowledge': 'Entiendo los riesgos y quiero continuar',
  'confirm.cancel': 'Cancelar',
  'confirm.enable': 'Activar acceso completo',
} satisfies Record<PermissionAccessKey, string>
