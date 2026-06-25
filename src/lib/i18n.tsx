import { createContext, useContext, useState, useCallback, ReactNode } from "react";

// ─── Translation dictionaries ───
const translations: Record<string, Record<string, string>> = {
  en: {
    "nav.dashboard": "Dashboard",
    "nav.crm": "CRM",
    "nav.sales": "Sales",
    "nav.finance": "Finance",
    "nav.hr": "HR",
    "nav.inventory": "Inventory",
    "nav.projects": "Projects",
    "nav.settings": "Settings",
    "nav.reporting": "Reporting",
    "common.save": "Save",
    "common.cancel": "Cancel",
    "common.delete": "Delete",
    "common.edit": "Edit",
    "common.create": "Create",
    "common.search": "Search",
    "common.export": "Export",
    "common.loading": "Loading...",
    "common.noData": "No data available",
    "common.confirm": "Confirm",
    "common.back": "Back",
    "common.next": "Next",
    "common.actions": "Actions",
    "common.status": "Status",
    "common.name": "Name",
    "common.email": "Email",
    "common.phone": "Phone",
    "common.date": "Date",
    "common.amount": "Amount",
    "common.total": "Total",
    "auth.login": "Sign in",
    "auth.signup": "Sign up",
    "auth.logout": "Sign out",
    "auth.forgotPassword": "Forgot password?",
    "currency.symbol": "A$",
  },
  es: {
    "nav.dashboard": "Tablero",
    "nav.crm": "CRM",
    "nav.sales": "Ventas",
    "nav.finance": "Finanzas",
    "nav.hr": "RRHH",
    "nav.inventory": "Inventario",
    "nav.projects": "Proyectos",
    "nav.settings": "Configuración",
    "nav.reporting": "Informes",
    "common.save": "Guardar",
    "common.cancel": "Cancelar",
    "common.delete": "Eliminar",
    "common.edit": "Editar",
    "common.create": "Crear",
    "common.search": "Buscar",
    "common.export": "Exportar",
    "common.loading": "Cargando...",
    "common.noData": "No hay datos disponibles",
    "common.confirm": "Confirmar",
    "common.back": "Atrás",
    "common.next": "Siguiente",
    "common.actions": "Acciones",
    "common.status": "Estado",
    "common.name": "Nombre",
    "common.email": "Correo",
    "common.phone": "Teléfono",
    "common.date": "Fecha",
    "common.amount": "Monto",
    "common.total": "Total",
    "auth.login": "Iniciar sesión",
    "auth.signup": "Registrarse",
    "auth.logout": "Cerrar sesión",
    "auth.forgotPassword": "¿Olvidaste tu contraseña?",
    "currency.symbol": "$",
  },
  fr: {
    "nav.dashboard": "Tableau de bord",
    "nav.crm": "CRM",
    "nav.sales": "Ventes",
    "nav.finance": "Finances",
    "nav.hr": "RH",
    "nav.inventory": "Inventaire",
    "nav.projects": "Projets",
    "nav.settings": "Paramètres",
    "nav.reporting": "Rapports",
    "common.save": "Sauvegarder",
    "common.cancel": "Annuler",
    "common.delete": "Supprimer",
    "common.edit": "Modifier",
    "common.create": "Créer",
    "common.search": "Rechercher",
    "common.export": "Exporter",
    "common.loading": "Chargement...",
    "common.noData": "Aucune donnée disponible",
    "common.confirm": "Confirmer",
    "common.back": "Retour",
    "common.next": "Suivant",
    "common.actions": "Actions",
    "common.status": "Statut",
    "common.name": "Nom",
    "common.email": "E-mail",
    "common.phone": "Téléphone",
    "common.date": "Date",
    "common.amount": "Montant",
    "common.total": "Total",
    "auth.login": "Se connecter",
    "auth.signup": "S'inscrire",
    "auth.logout": "Se déconnecter",
    "auth.forgotPassword": "Mot de passe oublié ?",
    "currency.symbol": "€",
  },
  de: {
    "nav.dashboard": "Dashboard",
    "nav.crm": "CRM",
    "nav.sales": "Verkauf",
    "nav.finance": "Finanzen",
    "nav.hr": "Personal",
    "nav.inventory": "Lager",
    "nav.projects": "Projekte",
    "nav.settings": "Einstellungen",
    "nav.reporting": "Berichte",
    "common.save": "Speichern",
    "common.cancel": "Abbrechen",
    "common.delete": "Löschen",
    "common.edit": "Bearbeiten",
    "common.create": "Erstellen",
    "common.search": "Suchen",
    "common.export": "Exportieren",
    "common.loading": "Wird geladen...",
    "common.noData": "Keine Daten verfügbar",
    "common.confirm": "Bestätigen",
    "common.back": "Zurück",
    "common.next": "Weiter",
    "common.actions": "Aktionen",
    "common.status": "Status",
    "common.name": "Name",
    "common.email": "E-Mail",
    "common.phone": "Telefon",
    "common.date": "Datum",
    "common.amount": "Betrag",
    "common.total": "Gesamt",
    "auth.login": "Anmelden",
    "auth.signup": "Registrieren",
    "auth.logout": "Abmelden",
    "auth.forgotPassword": "Passwort vergessen?",
    "currency.symbol": "€",
  },
  pt: {
    "nav.dashboard": "Painel",
    "nav.crm": "CRM",
    "nav.sales": "Vendas",
    "nav.finance": "Finanças",
    "nav.hr": "RH",
    "nav.inventory": "Estoque",
    "nav.projects": "Projetos",
    "nav.settings": "Configurações",
    "nav.reporting": "Relatórios",
    "common.save": "Salvar",
    "common.cancel": "Cancelar",
    "common.delete": "Excluir",
    "common.edit": "Editar",
    "common.create": "Criar",
    "common.search": "Pesquisar",
    "common.export": "Exportar",
    "common.loading": "Carregando...",
    "common.noData": "Nenhum dado disponível",
    "common.confirm": "Confirmar",
    "common.back": "Voltar",
    "common.next": "Próximo",
    "common.actions": "Ações",
    "common.status": "Status",
    "common.name": "Nome",
    "common.email": "E-mail",
    "common.phone": "Telefone",
    "common.date": "Data",
    "common.amount": "Valor",
    "common.total": "Total",
    "auth.login": "Entrar",
    "auth.signup": "Cadastrar",
    "auth.logout": "Sair",
    "auth.forgotPassword": "Esqueceu a senha?",
    "currency.symbol": "R$",
  },
  ar: {
    "nav.dashboard": "لوحة التحكم",
    "nav.crm": "إدارة العملاء",
    "nav.sales": "المبيعات",
    "nav.finance": "المالية",
    "nav.hr": "الموارد البشرية",
    "nav.inventory": "المخزون",
    "nav.projects": "المشاريع",
    "nav.settings": "الإعدادات",
    "nav.reporting": "التقارير",
    "common.save": "حفظ",
    "common.cancel": "إلغاء",
    "common.delete": "حذف",
    "common.edit": "تعديل",
    "common.create": "إنشاء",
    "common.search": "بحث",
    "common.export": "تصدير",
    "common.loading": "جاري التحميل...",
    "common.noData": "لا توجد بيانات",
    "common.confirm": "تأكيد",
    "common.back": "رجوع",
    "common.next": "التالي",
    "common.actions": "إجراءات",
    "common.status": "الحالة",
    "common.name": "الاسم",
    "common.email": "البريد الإلكتروني",
    "common.phone": "الهاتف",
    "common.date": "التاريخ",
    "common.amount": "المبلغ",
    "common.total": "الإجمالي",
    "auth.login": "تسجيل الدخول",
    "auth.signup": "إنشاء حساب",
    "auth.logout": "تسجيل الخروج",
    "auth.forgotPassword": "نسيت كلمة المرور؟",
    "currency.symbol": "د.إ",
  },
};

export const SUPPORTED_LOCALES = [
  { code: "en", name: "English", dir: "ltr" },
  { code: "es", name: "Español", dir: "ltr" },
  { code: "fr", name: "Français", dir: "ltr" },
  { code: "de", name: "Deutsch", dir: "ltr" },
  { code: "pt", name: "Português", dir: "ltr" },
  { code: "ar", name: "العربية", dir: "rtl" },
] as const;

interface I18nContextType {
  locale: string;
  setLocale: (locale: string) => void;
  t: (key: string, fallback?: string) => string;
  formatCurrency: (amount: number, currencyCode?: string) => string;
  formatDate: (date: string | Date, style?: "short" | "medium" | "long") => string;
  formatNumber: (num: number) => string;
}

const I18nContext = createContext<I18nContextType | undefined>(undefined);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState(() => {
    return localStorage.getItem("nexus_locale") || "en";
  });

  const setLocale = useCallback((newLocale: string) => {
    setLocaleState(newLocale);
    localStorage.setItem("nexus_locale", newLocale);
    const dir = SUPPORTED_LOCALES.find((l) => l.code === newLocale)?.dir || "ltr";
    document.documentElement.dir = dir;
    document.documentElement.lang = newLocale;
  }, []);

  const t = useCallback(
    (key: string, fallback?: string): string => {
      return translations[locale]?.[key] || translations.en?.[key] || fallback || key;
    },
    [locale]
  );

  const formatCurrency = useCallback(
    (amount: number, currencyCode = "AUD"): string => {
      try {
        return new Intl.NumberFormat(locale, {
          style: "currency",
          currency: currencyCode,
          minimumFractionDigits: 2,
        }).format(amount);
      } catch {
        return `${currencyCode} ${amount.toFixed(2)}`;
      }
    },
    [locale]
  );

  const formatDate = useCallback(
    (date: string | Date, style: "short" | "medium" | "long" = "medium"): string => {
      const d = typeof date === "string" ? new Date(date) : date;
      const options: Intl.DateTimeFormatOptions =
        style === "short"
          ? { month: "numeric", day: "numeric", year: "2-digit" }
          : style === "long"
          ? { weekday: "long", year: "numeric", month: "long", day: "numeric" }
          : { year: "numeric", month: "short", day: "numeric" };
      return new Intl.DateTimeFormat(locale, options).format(d);
    },
    [locale]
  );

  const formatNumber = useCallback(
    (num: number): string => {
      return new Intl.NumberFormat(locale).format(num);
    },
    [locale]
  );

  return (
    <I18nContext.Provider value={{ locale, setLocale, t, formatCurrency, formatDate, formatNumber }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  const context = useContext(I18nContext);
  if (!context) {
    throw new Error("useI18n must be used within an I18nProvider");
  }
  return context;
}
