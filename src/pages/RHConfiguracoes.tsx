import React from "react";
import { useSearchParams } from "react-router-dom";
import { MainLayout } from "@/components/layout/MainLayout";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Building2, Clock } from "lucide-react";
import { CompaniesPanel } from "@/components/rh/CompaniesPanel";
import { WorkSchedulePanel } from "@/components/settings/WorkSchedulePanel";
import { useAuth } from "@/contexts/AuthContext";

export default function RHConfiguracoes() {
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const isAdminOrOwner = user?.role === 'owner' || user?.role === 'admin';

  return (
    <MainLayout>
      <div className="space-y-8">
        <div className="animate-slide-up">
          <h1 className="text-3xl font-bold text-foreground">Configurações de RH</h1>
          <p className="mt-1 text-muted-foreground">
            Gerencie as regras globais do módulo de Recursos Humanos
          </p>
        </div>

        <Tabs defaultValue={searchParams.get("aba") === "empresas" ? "empresas" : "ponto"} className="w-full">
          <TabsList className="grid w-full grid-cols-2 lg:w-[400px]">
            <TabsTrigger value="ponto" className="flex items-center gap-2">
              <Clock className="h-4 w-4" />
              Ponto & Horário
            </TabsTrigger>
            <TabsTrigger value="empresas" className="flex items-center gap-2">
              <Building2 className="h-4 w-4" />
              Empresas
            </TabsTrigger>
          </TabsList>

          <TabsContent value="ponto" className="mt-6 space-y-6">
            <WorkSchedulePanel />
          </TabsContent>

          <TabsContent value="empresas" className="mt-6">
            <CompaniesPanel />
          </TabsContent>
        </Tabs>
      </div>
    </MainLayout>
  );
}
