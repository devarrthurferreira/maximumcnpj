# Simulador integrado · v0.72.0

## Origem e escopo

Motor portado da calculadora Maximum, repositório `devarrthurferreira/calculadora`, commit `d60e8bc3b2edcc2ebd4ff11cf584689f01d0d381`. Arquivos de referência: `src/lib/tax/{constants,engine,schema}.ts` e `src/lib/simulation.ts`. O modelo foi estendido nas versões posteriores; as mudanças de premissas são versionadas e conservam os snapshots anteriores. O adaptador troca somente a descrição da referência anual: receita mensal × 12 é estimativa, não RBT12 real consultada.

O cálculo gerencial compara Simples Puro, Simples Híbrido, Lucro Presumido e Lucro Real para 2027/2028. A homologação fiscal é independente desta integração. Não há alteração de declarações, notas, consultas ou dados financeiros originais.

## Contrato de entrada dos relatórios

`GET /api/v4/generations/:id/simulator?clientId=...` exige sessão ativa, workspace, vínculos da mesma empresa/geração, ambos os jobs COMPLETED/NET_V2 e conciliação integral de linhas, componentes e snapshots. Não recebe totais enviados pelo cliente. Retorna metadados dos arquivos, avisos de classificação e:

| Campo em centavos do arquivo | Campo no simulador |
|---|---|
| salesOptantCents | Faturamento vendas Optantes SN |
| salesNonOptantCents | Faturamento vendas Não Optantes SN |
| salesCpfCents | Faturamento Vendas de CPFs |
| purchasesOptantCents | Compras de empresas do Simples Nacional |
| purchasesNonOptantCents | Compras de empresas fora do Simples |

Somente CNPJ válido com OPTANTE explícito entra em Simples. Não confirmados conservam a fonte e entram no grupo gerencial Não optante. CPF é separado apenas nas vendas. Todas as linhas financeiras são preservadas; deduplicação serve para pesquisa/contagem de documentos, não para eliminar valores.

O usuário confirma que os dois arquivos representam o mesmo período e seleciona 1–12 meses. Os valores são divididos pelo período e arredondados em centavos com distribuição pelos maiores restos, de modo que os três grupos de vendas e os dois de compras somem o total mensal arredondado. O conteúdo importado não contém competência fiscal validada pelo sistema, portanto essa conferência é explícita.

## Formulário e modelo

A soma dos três grupos de faturamento vira `salesRevenue`. Compras viram `simplePurchases` e `regularPurchases`. Até a v0.20.3, `serviceRevenue`, `salaries`, `benefits`, `adminExpenses`, `rent` e `cardExpenses` eram preenchidos manualmente, com zero explícito se ausentes. A orientação para serviços era: não repetir serviços já registrados no relatório de vendas. Portanto, o serviço manual legado é uma receita mensal adicional ao total importado.

Desde a v0.21.0, serviços importados são separados das mercadorias e preenchem `serviceRevenue`, que passa a representar o total mensal de serviços do cenário e pode ser ajustado. A migração automática corrigida na v0.22.1 soma o serviço manual legado à média dos serviços importados, enquanto retira essa média dos grupos de mercadorias. Não divide nem multiplica novamente o valor manual mensal. O snapshot registra as três parcelas e mantém o original. Cenários já separados conservam seu ajuste em relação à base importada, sem aplicar novamente a regra legada.

Valores monetários em reais, não negativos e com duas casas; ano 2027/2028; vendas anexo I/II; serviços III/IV/V. Despesas continuam exigindo preenchimento manual, inclusive zero quando ausentes.

`calculateSimulation(draft)` recebe `{year,salesAnnex,serviceAnnex,values}` e retorna regimes, DRE anual, créditos, avisos e memória. O cadastro do cliente vem da geração, sem pedir novo cadastro. Grupos de compradores apenas discriminam as receitas; não alteram as alíquotas do motor original.

Premissas usadas na v0.46.0: CBS 11,3%, IBS 0,10%, ICMS 18%, ISS 5%, encargos 27,8%, créditos SN 1,5%+0,02%; vendas comércio/indústria, serviços III/IV/V; base presumida vendas 8%/12% e serviços 32%, acréscimo relativo de 10% nos coeficientes sobre parcela anual acima de R$5 milhões. ICMS/ISS fora do DAS e encargos extras permanecem conforme o wizard original; cenários que exigem ajustes expõem os alertas/indisponibilidade originais.

Essas taxas/bases são hipóteses do simulador. Classificar um fornecedor como fora do Simples, inclusive CPF ou não confirmado, não comprova crédito fiscal; o modelo mantém sua premissa de crédito, com aviso visível para conferência nas notas. IBS/CBS efetivos, enquadramento da atividade, fator R, benefícios, sublimite e peculiaridades setoriais exigem validação própria.

Na v0.64.0, o motor usa as referências de CBS de 11,20% e IBS de 0,10% adotadas na v0.63.0. O acréscimo dos coeficientes do Lucro Presumido para o excedente de R$ 5 milhões anuais segue a vigência de cada tributo no ano do cenário. [Memória de IRPJ e CSLL](irpj-adicional.md).

Desde a v0.69.0, a referência total de CBS e IBS é **10,50%**, sendo CBS de **10,40%** e IBS de **0,10%**. As reduções de saída são aplicadas proporcionalmente aos dois tributos, e os créditos regulares usam essa mesma referência. A mudança vale para novos cálculos; as DREs publicadas mantêm os parâmetros e valores da emissão.

## Conferência de CBS e IBS

Na v0.72.0, use a mesma competência e a mesma coluna nos dois quadros. A linha de débito é uma dedução (sinal negativo) na DRE. O imposto devido aparece positivo no quadro de impostos. Cada tributo é apurado separadamente no mês. A simulação mantém a premissa de não transferir automaticamente sobras para outro mês.

O Híbrido mantém o ICMS e o ISS próprios. Quando esses tributos integram o DAS, o motor considera as parcelas locais da partilha sobre as bases correspondentes. Quando são externos, usa a apuração de fora do DAS. Isso pode mudar o débito de CBS/IBS entre colunas, mesmo com os mesmos créditos gerados nas compras. O Simples Puro mantém esta linha zerada.

1. O crédito utilizado (C) é o menor entre o débito em módulo e o crédito potencial de compras de cada tributo. O cálculo ocorre separadamente para CBS e IBS. O valor de C reduz o custo das compras e é o mesmo que se subtrai do débito na conferência dos impostos.
2. A DRE soma à receita líquida o custo com sinal negativo e o crédito utilizado. O resultado antes dos impostos sobre o lucro segue esse critério inclusive para as [provisões acumuladas do Lucro Real](irpj-adicional.md) de janeiro a setembro.
3. O consolidado soma os valores utilizados em cada mês. Confira a base, o débito e o crédito em **Conferir cálculo dos impostos e créditos**. Uma emissão histórica conserva os custos e o lucro originalmente calculados. Gere outra DRE para aplicar o critério novo.

Exemplo no Lucro Presumido, com venda mensal de R$ 10.000,00, ICMS de referência de 18%, sem redução de CBS/IBS, compras elegíveis de R$ 20.000,00 em janeiro e nenhuma compra em fevereiro.

| Competência | Débito (D) | Crédito utilizado (C) | D − C |
| --- | ---: | ---: | ---: |
| Janeiro | 779,18 | 779,18 | 0,00 |
| Fevereiro | 779,18 | 0,00 | 779,18 |
| Total em R$ | 1.558,36 | 779,18 | 779,18 |

A falta de transferência automática é uma premissa gerencial. Na apuração fiscal, confira os saldos de períodos anteriores, a elegibilidade dos créditos e os tributos incidentes nas operações, conforme os arts. 12, 41, 43 e 45 da [LC 214/2025 atualizada](https://www2.camara.leg.br/legin/fed/leicom/2025/leicomplementar-214-16-janeiro-2025-796905-normaatualizada-pl.html).

## Referências e validação

Fontes normativas originais em `TAX_SOURCES`: LC214/2025 consolidada (anexos XVIII–XXII e arts.47/344/347), LC123/2006, LC87/1996, Lei9.249/1995, LC224/2025 e Lei9.718/1998. A integração inicial usava CBS de 9,11%. Na v0.46.0, as simulações passaram a usar 11,3% como premissa solicitada, conforme referência calculada pelo TCU em 28/10/2026, ainda sujeita à fixação pelo Senado. Esse cenário não aplica automaticamente o redutor transitório de 0,1 ponto percentual de 2027/2028. As taxas, inclusive o crédito SN de 1,5%+0,02%, permanecem premissas do modelo, sem homologação como taxas oficiais universais. A memória e os avisos identificam as taxas efetivas de cada cálculo; snapshots antigos preservam seus parâmetros.

32 regressões do motor cobrem fixtures do original, faixas/limites, créditos, ISS, IRPJ, entrada inválida, determinismo e estimativa anual. Integrações conferem cinco totais, fonte, documentos repetidos, isolamento, snapshots divergentes e bloqueio de versão antiga. Navegador confere autofill, zero versus campo vazio, período, edição, restauração, exportação e DRE responsiva.

## Persistência e resultado

O rascunho de edição permanece no sessionStorage. Ao gerar, o navegador envia apenas o pedido validável a `POST /api/v4/simulations`: UUID, geração/empresa, período confirmado, cinco grupos mensais em BRL, draft com valores/ano/anexos e eventual parentSimulationId. O servidor reconcilia novamente as origens, confere somas/precisão, obtém parâmetros efetivos e calcula o resultado com o mesmo motor. Resultados ou fontes forjados no payload são rejeitados.

A coleção `simulations` guarda snapshot imutável: origem dos dois arquivos, totais importados e médias mensais, ajustes explícitos, draft, engineInput (taxas e bases efetivas), taxSources, resultado completo/DRE/avisos/memória, versão do modelo/commit do motor, autoria/data e parentSimulationId. Nenhum arquivo ou linha original é duplicado. Repetição idêntica do UUID retorna o mesmo registro; conteúdo diferente gera conflito.

GET do detalhe somente lê o snapshot do workspace. A listagem tem pesquisa por empresa/código/título/autor, filtros empresa/ano e paginação 20 por vez. Abrir um resultado não o altera, recalcula ou reconsulta. Para experimentar mudanças, a UI cria uma nova versão a partir da anterior; a gravação reconcilia a fonte atual e não substitui o histórico.

Gráficos usam os valores efetivos da simulação, identificando a escala mensal/anual, valores negativos, base nula e regimes indisponíveis. Avisos e premissas são agrupados em uma faixa expansível; ao abrir, todos os detalhes ficam visíveis. DRE permanece ao final com Indicador fixo.

Exportação JSON conserva todos os campos do snapshot, inclusive taxas/bases e proveniência. Cenários realizados antes do histórico persistente (v0.10.0) não existiam no MongoDB: precisam ser gerados novamente a partir da geração/rascunho disponível para serem registrados. Não há migração de resultados inexistentes.

Testes de integração validam repetição/concorrência, payload forjado, precisão, filtros, permissões, workspace, origem e preservação histórica. O fluxo completo é exercitado em MongoDB descartável com relatórios sintéticos de CPF, sem consultar provedores externos, e reabertura em nova sessão de navegador.
