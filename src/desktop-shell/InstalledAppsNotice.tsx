import { useLocale } from "../hooks/useLocale";

interface Props {
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  showLoading?: boolean;
}

/** 各索引入口复用错误提示与真实重读操作；已确认应用仍可正常使用。 */
export default function InstalledAppsNotice({ loading, error, onRetry, showLoading = false }: Props) {
  const { t } = useLocale();
  if (loading) {
    return showLoading ? <div className="ds-search-state" role="status">{t("desktopShell.appsIndexing")}</div> : null;
  }
  if (!error) return null;
  return (
    <div className="ds-search-error" role="alert">
      <span>{t("desktopShell.appsIndexReadFailed")}</span>
      <button type="button" className="ds-link" aria-label={t("desktopShell.appsIndexRetry")} onClick={onRetry}>
        {t("desktopShell.retry")}
      </button>
    </div>
  );
}
