# Sensor de papel: a impressora diz se o cupom saiu (5.1.0)

> Por que existe, como decide e como testar numa loja. Nasceu do pedido #94897 da Capucho, pago e perdido na noite de
> 21/12/2026. Decisões do João em 22/12/2026. Em 23/12/2026: pronto e ensaiado com impressora de mentira; falta o
> teste com papel no balcão da Capucho antes de publicar para todas as lojas.

## O problema

O Windows só sabe que o trabalho saiu da fila. Se isso quer dizer papel, depende da porta:

| Porta | Sem papel, o Windows… | Lojas (22/12/2026) |
|---|---|---|
| `USBnnn` | trava o trabalho, e a 4.1 já acusa "parado na fila do Windows" | Vaqueiro (TANCA), Taaki (HPRT), Ditali (POS-80C), Kenai (POS58) |
| `COMn` (inclusive USB que vira COM) | **despeja os dados do mesmo jeito e diz que imprimiu** | Capucho (ELGIN i9, COM3), O Rancho (Bematech, COM3), Tempero (Daruma, COM5) |
| Rede | depende do modelo | Luna (EPSON TM-T) |

Na Capucho a bobina acabou no meio de um cupom. Ele e os seguintes foram dados como impressos.

## O que foi decidido

1. Antes de cada cupom, perguntar à impressora. Sem papel: não imprime, e a fila espera no sistema.
2. Depois do cupom, perguntar de novo (4 vezes, uns 3 s, porque ela ainda imprime o que está na memória). Se acabou no
   meio, **não conta como impresso**.
3. Avisar alto: bipe a cada 4 s (por até 30 min), janela por cima sem roubar o teclado, faixa vermelha na tela Pedidos do ClickExpress.
4. Papel de volta: o cupom cortado sai de novo, inteiro, com **2ª VIA** no topo; depois saem os que esperavam.

O item 4 é a única exceção à regra de 25/11/2026 (o gerenciador nunca reimprime sozinho): aqui o cupom repetido e
marcado custa menos que o pedido perdido.

## Quem decide é só a impressora que provou que sabe

Uma impressora que vive dizendo "sem papel" pararia a loja. Por isso ela só segura a fila depois de:

- ter dito pelo menos uma vez que **tem** papel; e
- falar uma língua com assinatura própria (ESC/POS) **ou** passar no teste sem papel da aba Papel (Bematech, Daruma e
  Elgin respondem um byte solto, que pode ser lixo).

| Situação (vai no sinal de 60 s, campo `sensor`) | O que quer dizer |
|---|---|
| `provado` | já acusou falta de papel. Só aqui o "impresso" sai com a prova `sensor_papel` |
| `responde` | responde, mas ainda não a vimos sem papel |
| `desligado` | a loja desligou na aba Papel, ou ela não percebe a falta |
| `nao_responde` | não dá para saber. Tudo funciona como na 5.0, e a tela diz isso com todas as letras |

Saídas para não prender a loja: "Tem papel, imprimir assim mesmo" ignora o sensor por 12 h; se ela para de responder
por 3 min com a fila presa, a fila anda; cupom guardado vale por 12 h.

A pergunta vai crua para a impressora, e numa de escritório poderia virar uma folha com lixo. Sozinho, o gerenciador só
pergunta para impressora de cupom (papel configurado na aba Impressão ou papel padrão do driver até 120 mm). Na serial
ele usa a velocidade que o Windows usa para imprimir naquela porta.

## Teste na loja (2 minutos, loja parada)

Aba **Papel** do gerenciador, na ordem:

1. **Com papel:** tem de responder "tem papel".
2. **Sem papel:** tirar a bobina, fechar a tampa, clicar. Tem de perceber.
3. **Acabou no meio:** bobina no lugar, clicar e abrir a tampa enquanto imprime. Fechar a tampa: o cupom sai de novo
   com 2ª VIA.

"Fingir que acabou" mostra o aviso e a 2ª VIA em qualquer impressora, sem mexer na bobina.

De longe: em Parametrização › Fila de Impressão, **Pedir logs** traz as linhas "Teste de papel" e "Sensor de papel" com
a porta, a língua e o que ela respondeu.

## Se ela não responder

1. Conferir a porta no log. `Bematech_COMn` e impressora compartilhada não deixam perguntar: a porta é do programa da
   marca, ou de outro computador. Trocar para a porta direta resolve.
2. ELGIN i9 em COM que fica calada: passar a USB para o modo impressora (utilitário da Elgin). Em `USBnnn` o próprio
   Windows já trava o trabalho sem papel, e a loja fica coberta mesmo sem o sensor.

## Limites

- Segura a fila inteira, não por impressora: toda loja usa uma só.
- Computador desligado não avisa nada. O sistema mostra "desligado" em 3 minutos.
- Os códigos das marcas vêm do Projeto ACBr (LGPL 2.1). O da Elgin e o da Daruma nunca foram vistos por nós numa
  impressora de verdade.

## Publicar

O lado do ClickExpress (campos do sinal, prova `sensor_papel`, faixa vermelha) sobe **antes**: sem ele a API antiga
ignora os campos novos e grava "sem checagem do Windows". Depois, merge na `main` = todas as lojas em até 45 min.
