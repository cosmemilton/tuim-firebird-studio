# Guia rápido do Explorador

Entre no [console local](http://localhost:44292/), expanda o banco e aguarde **Catálogo carregado**. Use **⋯** ou **Shift+F10** para abrir o menu da conexão.

## Localizar um campo e seguir dependências

1. Em **⋯ → Buscar em metadados** (**Alt+Shift+F**), digite parte do nome e pressione **Enter**. A busca retorna até 50 objetos e colunas, sem ler dados das linhas.
2. Na demonstração, abra **CLIENTES · NOME → Dependências**. Em **Usado por**, abra a view **V_CLIENTES**. Em **Dependências → Depende de**, volte a **CLIENTES**. A lista mostra vínculos diretos.

## Comparar e baixar

Expanda dois bancos. Em **⋯ → Comparar estrutura**, escolha os dois lados e pressione **Comparar**. **Em ambos** indica coincidência de nome e tipo de objeto. Selecione uma **Tabela em comum** para comparar as colunas.

**Baixar comparação** revalida o acesso e gera um TXT UTF-8 com o inventário filtrado e as diferenças de nome ou tipo das colunas. Para atualizar a leitura, repita **Comparar**. Confira o aviso de comparação parcial quando o catálogo ultrapassar 1.000 objetos por categoria e banco.

## Reutilizar consultas e acompanhar atividade

- **Editor SQL → Consulta → Consultas salvas** guarda o SELECT por conta e conexão. Abrir restaura o texto sem executar. Use **Ctrl+Enter** para consultar até 50 linhas.
- **⋯ → Monitor do banco** mostra conexões e transações visíveis ao usuário Firebird naquele banco, excluindo a sessão de coleta. **Atualizar** renova as contagens e o horário UTC.

## Escopo da verificação

Teste local em 12/12/2026 com Firebird 3 e dados fictícios, restrito a 127.0.0.1, sem publicação. Respeite as permissões da conta e do Firebird. O TXT contém nomes de bancos e objetos. Compartilhe apenas com pessoas autorizadas.
