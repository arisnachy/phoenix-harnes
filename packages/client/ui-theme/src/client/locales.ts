/** `settings.theme` namespace dictionaries (the Appearance row's copy). */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'appearance.description': "选择应用的颜色和字体。",
  'appearance.mode': "颜色模式",
  'appearance.preset': "主题",
  'appearance.custom': "自定义颜色",
  'appearance.font': "字体",
  'appearance.accent': "强调色",
  'appearance.background': "背景色",
  'appearance.foreground': "前景色",
  'appearance.preview': "实时预览",
  'appearance.apply': "应用",
  'appearance.reset': "恢复默认",
  'appearance.advanced': "高级选项",
  'appearance.json': "主题 JSON",
  'appearance.export': "导出",
  'appearance.import': "导入",
  'appearance.invalid': "主题无效或对比度不足。",
  'appearance.title': '外观',
  'appearance.light': '浅色',
  'appearance.dark': '深色',
  'appearance.system': '跟随系统',
} satisfies Record<string, string>

/** The settings.theme namespace key union. */
export type ThemeKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'appearance.description': "Choose the colors and fonts of the application.",
  'appearance.mode': "Color mode",
  'appearance.preset': "Theme",
  'appearance.custom': "Custom colors",
  'appearance.font': "Font",
  'appearance.accent': "Accent color",
  'appearance.background': "Background color",
  'appearance.foreground': "Foreground color",
  'appearance.preview': "Live preview",
  'appearance.apply': "Apply",
  'appearance.reset': "Restore defaults",
  'appearance.advanced': "Advanced options",
  'appearance.json': "Theme JSON",
  'appearance.export': "Export",
  'appearance.import': "Import",
  'appearance.invalid': "Invalid theme or insufficient contrast.",
  'appearance.title': 'Appearance',
  'appearance.light': 'Light',
  'appearance.dark': 'Dark',
  'appearance.system': 'System',
} satisfies Record<ThemeKey, string>


/** Spanish dictionary. */
export const es = {
  'appearance.description': "Elige los colores y fuentes de la aplicación.",
  'appearance.mode': "Modo de color",
  'appearance.preset': "Tema",
  'appearance.custom': "Colores personalizados",
  'appearance.font': "Tipografía",
  'appearance.accent': "Color de realce",
  'appearance.background': "Color de fondo",
  'appearance.foreground': "Color de primer plano",
  'appearance.preview': "Vista previa en tiempo real",
  'appearance.apply': "Aplicar",
  'appearance.reset': "Restablecer",
  'appearance.advanced': "Opciones avanzadas",
  'appearance.json': "Tema JSON",
  'appearance.export': "Exportar",
  'appearance.import': "Importar",
  'appearance.invalid': "Tema inválido o contraste insuficiente.",
  'appearance.title': 'Apariencia',
  'appearance.light': 'Claro',
  'appearance.dark': 'Oscuro',
  'appearance.system': 'Sistema',
} satisfies Record<ThemeKey, string>
