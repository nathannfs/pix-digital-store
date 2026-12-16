/** The products for sale. Fictional; each one points to a file in files/. */
export interface Product {
  id: string;
  title: string;
  description: string;
  priceCents: number;
  file: string;
}

export const CATALOG: Product[] = [
  {
    id: "planilha-precos",
    title: "Planilha de precificação para serviços",
    description: "Calcula o preço por hora a partir dos custos fixos, impostos e da margem que você quer.",
    priceCents: 2990,
    file: "planilha-precificacao.csv",
  },
  {
    id: "guia-agenda",
    title: "Guia: agenda cheia sem depender de indicação",
    description: "Roteiro de 14 dias com mensagens prontas para reativar clientes antigos.",
    priceCents: 4700,
    file: "guia-agenda-cheia.md",
  },
  {
    id: "kit-contratos",
    title: "Kit de modelos de contrato",
    description: "Três modelos editáveis: prestação de serviço, pacote mensal e termo de cancelamento.",
    priceCents: 6900,
    file: "kit-contratos.md",
  },
];

export function findProduct(id: string): Product | undefined {
  return CATALOG.find((p) => p.id === id);
}
