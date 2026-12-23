# Sensor de papel: a impressora diz se o cupom saiu (5.1)

> Por que existe, como decide e como testar numa loja. Nasceu do pedido #94897 da Capucho, pago e perdido na noite de
> 21/12/2026. Decisões do João em 22 e 23/12/2026. Vai para todas as lojas **sem mudar nada nelas**: só segura pedido
> onde a impressora passou no teste sem papel da aba Papel. Nas lojas desde 23/12/2026; nenhuma fez o teste ainda.

## O problema

O Windows só sabe que o trabalho saiu da fila. Se isso quer dizer papel, depende da porta:

| Porta | Sem papel, o Windows… | Lojas (22/12/2026) |
|---|---|---|
| `USBnnn` | trava o trabalho, e a 4.1 já acusa "parado na fila do Windows" | Vaqueiro (TANCA), Taaki (HPRT), Ditali (POS-80C), Kenai (POS58) |
| `COMn` (inclusive USB que vira COM) | **despeja os dados do mesmo jeito e diz que imprimiu** | Capucho (ELGIN i9, COM3), O Rancho (Bematech, COM3), Tempero (Daruma, COM5) |
| Rede | depende do modelo | Luna (EPSON TM-T) |

Na Capucho a bobina acabou no meio de um cupom. Ele e os seguintes foram dados como impressos.

## Sem o teste, nada muda (João, 23/12/2026)

A loja que não fez o teste 2 da aba Papel imprime como na 5.0: não segura, não avisa e não reimprime, nem com a
impressora dizendo que acabou o papel. A única novidade é a pergunta, para saber se ela responde: uma vez na abertura do
programa e, se ninguém respondeu, mais uma depois do primeiro cupom. O resultado aparece em Parametrização › Fila de
Impressão, no cartão do computador ("falta testar na aba Papel" ou "não avisa quando acaba o papel").

| Situação (vai no sinal de 60 s, campo `sensor`) | O que quer dizer |
|---|---|
| `provado` | passou no teste sem papel. **Só aqui vale a seção seguinte**, e só aqui o "impresso" sai com a prova `sensor_papel` (menos se o cupom ficou mais de 8 s na fila do Windows: bobina trocada às pressas, pode ter saído em dois pedaços) |
| `responde` | responde, mas falta o teste. Tudo como na 5.0 |
| `desligado` | a loja desligou na aba Papel, ou ela não percebeu a falta no teste. Tudo como na 5.0 |
| `nao_responde` | não dá para saber. Tudo como na 5.0, e a tela diz isso com todas as letras |

O teste existe porque uma impressora que vive dizendo "sem papel" pararia a loja. Para fazer o teste 2, ela precisa ter
dito antes que **tem** papel (teste 1).

## O primeiro dia nas lojas (23/12/2026)

| Loja | Impressora | Respondeu? |
|---|---|---|
| O Rancho, Ditali, Vaqueiro | Bematech MP-4200 HS (COM3), POS-80C (USB002), TANCA TP-550 (USB001) | **Sim.** Falta só o teste da aba Papel |
| Capucho | ELGIN i9 (COM3) | Não, por **defeito nosso**: ligada, 7 s depois de imprimir, a porta foi recusada pelo .NET (`ArgumentException` no `SerialPort.Open()`), porque o driver da COM virtual não responde às perguntas de porta serial. Na 5.1.1, recusou: abre direto (`CreateFile`), como já era nas `USBnnn` |
| Tempero | Daruma DR800 (COM5) | Só depois do 1º cupom (em ESC/POS): na abertura, o computador frio levou mais de 15 s para abrir o PowerShell. Na 5.1.1, a impressora que nunca respondeu tem 60 s; a que já respondeu continua com 15 s, porque pode haver cupom esperando |
| Luna | EPSON TM-T (rede) | Não: aceitou a conexão e ficou calada, com o Windows dizendo "Sem papel" e 3 trabalhos presos desde a véspera. Conferir de novo depois da bobina |

O conserto da Capucho foi provado num Windows de verdade com uma porta que o .NET recusa com o mesmo erro (teste "serial
que o .NET recusa"; no laboratório, `ensaio-windows/ensaio-com.js`). Na ELGIN dela ainda não.

## O que muda na loja que passou no teste

1. Antes de cada cupom, perguntar à impressora. Sem papel: não imprime, e a fila espera no sistema.
2. Depois do cupom, perguntar de novo (4 vezes, uns 3 s, porque ela ainda imprime o que está na memória). Se acabou no
   meio, **não conta como impresso**. Falta dita uma vez só pode ser ruído da porta: pergunta outra vez antes de acreditar.
3. Avisar alto: bipe a cada 4 s (por até 30 min), janela por cima sem roubar o teclado, faixa vermelha na tela Pedidos do ClickExpress.
4. Papel de volta: o cupom cortado sai de novo, inteiro, com **2ª VIA** no topo; depois saem os que esperavam. É a única
   exceção à regra de 25/11/2026 (o gerenciador nunca reimprime sozinho): aqui o cupom repetido e marcado custa menos
   que o pedido perdido.
5. A impressora que **cala** (desligada, sem cabo, tampa aberta) também segura a fila. Antes de acreditar, o gerenciador
   insiste por 30 s e relê a porta no Windows. Se quem não responde é o Windows, não conclui nada e segue como na 5.0.
   O cupom em que ela calou **não se repete**, porque ela não disse que faltou papel: vira erro com "confira se ele
   saiu", e a loja decide. Repetir também este caso é uma linha (`conferir`, em `guardaPapel.guardar`), se o João quiser.

## Quando algo dá errado com a fila segurada

| O que acontece | O que o gerenciador faz |
|---|---|
| Ela para de responder (tampa aberta, desligada, foram comprar bobina) | **Continua segurando** e a tela muda para "A impressora não está respondendo". Mandar cupom para quem não responde é perder o cupom |
| O sensor mente: diz que falta papel com a bobina no lugar | "Tem papel, imprimir assim mesmo" ignora o sensor por 12 h. O teste 1 da aba Papel volta ao normal |
| Ela acusa falta em 3 cupons seguidos dentro de 10 min | Bobina nenhuma acaba 3 vezes sem um cupom inteiro no meio: ignora o sensor por 12 h sozinho, para não reimprimir sem fim. O cupom que estava nisso vira erro com "confira se este cupom saiu" |
| O cupom guardado não imprime nem com papel (3 tentativas), ou a impressora trava | Sai da lista e a API recebe o motivo ("Não saiu no papel"). Quem decide reenviar é a loja; travamento a própria API reenvia uma vez |
| A loja troca a impressora padrão | O que esperava pela antiga sai na nova |
| A loja pausa a impressão | Nada sai, o som para e a tela fala da pausa. Ao retomar ainda sem papel, avisa de novo |
| O aplicativo fecha no meio | O que esperava está gravado e sai na próxima abertura, antes dos pedidos novos. Vale por 12 h |

## Perguntar sem estragar cupom

A pergunta vai crua para a impressora, e numa de escritório poderia virar uma folha com lixo. Sozinho, o gerenciador só
pergunta para impressora de cupom (papel configurado na aba Impressão ou papel padrão do driver até 120 mm). Na serial
ele usa a velocidade que o Windows usa para imprimir naquela porta.

## Teste na loja (2 minutos, loja parada)

Aba **Papel** do gerenciador, na ordem:

1. **Com papel:** tem de responder "tem papel".
2. **Sem papel:** tirar a bobina, fechar a tampa, clicar. Tem de perceber. **Passou aqui, a loja está coberta** a partir
   deste momento. A chave da mesma aba desliga.
3. **Acabou no meio:** bobina no lugar, clicar e abrir a tampa enquanto imprime. Só fechar quando aparecer a resposta
   (a que cala de tampa aberta leva uns 40 s). Fechou: o cupom sai de novo com 2ª VIA, ou a tela diz que ele é para
   conferir, se ela só calou.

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
- Computador desligado não avisa nada. O sistema mostra "desligado" em 3 minutos. Dormindo era igual; desde a 5.1.1 ele
  não dorme sozinho com o programa aberto.
- Loja sem o teste em porta serial continua no escuro, como na 5.0: o cupom que não saiu aparece como impresso. O teste 2
  da aba Papel resolve isso.
- Trocou a impressora por outra na mesma porta e com o mesmo nome no Windows: refazer os testes 1 e 2.
- Bobina trocada em menos de 30 s, com a impressora calada desde o cupom: ele conta como impresso, com a prova do
  Windows. Quem trocou estava com o pedaço na mão.
- Com `USBnnn`, o resto do cupom cortado fica preso na fila do Windows e sai quando o papel volta, junto com a 2ª VIA.
- Papel que acaba bem na última linha gera uma 2ª VIA à toa: a impressora não sabe dizer se a ponta saiu.
- Outro programa que imprima na mesma impressora no mesmo instante não sabe da nossa pergunta. Não vimos acontecer.
- Os códigos das marcas vêm do Projeto ACBr (LGPL 2.1). O da Elgin e o da Daruma nunca foram vistos por nós numa
  impressora de verdade.

## Loja simulada

O gerenciador de verdade contra uma impressora, um Windows e uma API de mentira, com bobina acabando, tampa, tomada,
ruído, programa caindo e pausa no meio. O roteiro fica no laboratório do ClickExpress
(`~/.local/share/clickexpress-laboratorio/impressao/loja-simulada/`, com LEIA-ME). Em 23/12/2026:

| Loja | Noites (30 pedidos cada) | Cupons cortados | "Impresso" sem ter saído |
|---|---|---|---|
| sem o teste, na 5.0.0 | 75 | 99 | 290 |
| sem o teste, na 5.1 | 75 | 111 | 298 |
| com o teste feito (`normal`, `calma` e `falha`) | 90 | 117 | **0** |
| com o teste feito e um sensor que mente (`mente`) | 10 | 13 | 63 |

As duas primeiras linhas são a mesma loja: a diferença é sorteio, e a entrega ao Windows leva o mesmo tempo (uns 20 ms
no simulador). Na última, a impressora acusa falta em todo cupom, o gerenciador desiste dela por 12 h e a loja volta a
ser a da 5.0, que é o pior caso possível.

## Publicar

O lado do ClickExpress (campos do sinal, prova `sensor_papel`, faixa vermelha) está no ar desde 23/12/2026 (#244). Merge
na `main` = todas as lojas em até 45 min.
