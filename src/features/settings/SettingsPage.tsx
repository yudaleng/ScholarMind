import { useTranslation } from "react-i18next";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AboutUpdatesTab } from "@/features/settings/AboutUpdatesTab";
import { AppearanceTab } from "@/features/settings/AppearanceTab";
import { BackupMigrationTab } from "@/features/settings/BackupMigrationTab";
import { BatchDefaultsTab } from "@/features/settings/BatchDefaultsTab";
import { DataSourcesTab } from "@/features/settings/DataSourcesTab";
import { ModelSlotsTab } from "@/features/settings/ModelSlotsTab";
import { ProvidersTab } from "@/features/settings/ProvidersTab";
import { SecurityDiagnosticsTab } from "@/features/settings/SecurityDiagnosticsTab";
import { type SettingsTab, useAppStore } from "@/stores/useAppStore";

export function SettingsPage() {
  const { t } = useTranslation();
  const { activeSettingsTab, openSettingsTab } = useAppStore();

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div>
        <h1 className="text-lg font-semibold tracking-tight">
          {t("settings.title")}
        </h1>
        <p className="mt-0.5 text-xs text-[var(--text-muted)]">
          {t("settings.subtitle")}
        </p>
      </div>

      <Tabs
        value={activeSettingsTab}
        onValueChange={(val) => openSettingsTab(val as SettingsTab)}
      >
        <TabsList className="flex-wrap">
          <TabsTrigger value="providers">
            {t("settings.tabs.providers")}
          </TabsTrigger>
          <TabsTrigger value="slots">{t("settings.tabs.slots")}</TabsTrigger>
          <TabsTrigger value="datasources">
            {t("settings.tabs.datasources")}
          </TabsTrigger>
          <TabsTrigger value="batch">{t("settings.tabs.batch")}</TabsTrigger>
          <TabsTrigger value="backup">{t("settings.tabs.backup")}</TabsTrigger>
          <TabsTrigger value="security">
            {t("settings.tabs.security")}
          </TabsTrigger>
          <TabsTrigger value="appearance">
            {t("settings.tabs.appearance")}
          </TabsTrigger>
          <TabsTrigger value="about">{t("settings.tabs.about")}</TabsTrigger>
        </TabsList>

        <TabsContent value="providers">
          <ProvidersTab />
        </TabsContent>
        <TabsContent value="slots">
          <ModelSlotsTab />
        </TabsContent>
        <TabsContent value="datasources">
          <DataSourcesTab />
        </TabsContent>
        <TabsContent value="batch">
          <BatchDefaultsTab />
        </TabsContent>
        <TabsContent value="backup">
          <BackupMigrationTab />
        </TabsContent>
        <TabsContent value="security">
          <SecurityDiagnosticsTab />
        </TabsContent>
        <TabsContent value="appearance">
          <AppearanceTab />
        </TabsContent>
        <TabsContent value="about">
          <AboutUpdatesTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}
