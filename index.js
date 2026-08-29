require('dotenv').config();
const { Client, GatewayIntentBits, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, EmbedBuilder, AttachmentBuilder, ChannelType } = require('discord.js');
const Canvas = require('canvas');
const sqlite3 = require('sqlite3').verbose();
const axios = require('axios');

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers
    ]
});

const TOKEN = process.env.DISCORD_TOKEN;

// --- CONFIGURACIÓN DE CANALES ---
const CANAL_ECONOMIA = '1543007034340024341';
const CANAL_DNI_LICENCIA = '1543253574732091562';
const CANAL_MULTAS = '1543028708028190742';
const CANAL_VERIFICACION = '1543000541473284186';
const LOG_CHANNEL_ID = '1543017656054190160';

// --- CONFIGURACIÓN DE BASE DE DATOS SQLITE ---
const db = new sqlite3.Database('./economia.db', (err) => {
    if (err) console.error('Error al abrir la base de datos:', err.message);
    else console.log('Conectado a la base de datos SQLite.');
});

// Crear tablas y asegurar columnas
db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS usuarios (
        id TEXT PRIMARY KEY,
        efectivo REAL DEFAULT 0,
        banco REAL DEFAULT 0,
        prestamo_activo REAL DEFAULT 0,
        ultimo_claim INTEGER DEFAULT 0,
        verificado INTEGER DEFAULT 0,
        roblox_user TEXT DEFAULT '',
        roblox_id TEXT DEFAULT '',
        avatar_inicial TEXT DEFAULT ''
    )`, () => {
        db.run(`ALTER TABLE usuarios ADD COLUMN ultimo_claim INTEGER DEFAULT 0`, () => {});
        db.run(`ALTER TABLE usuarios ADD COLUMN verificado INTEGER DEFAULT 0`, () => {});
        db.run(`ALTER TABLE usuarios ADD COLUMN roblox_user TEXT DEFAULT ''`, () => {});
        db.run(`ALTER TABLE usuarios ADD COLUMN roblox_id TEXT DEFAULT ''`, () => {});
        db.run(`ALTER TABLE usuarios ADD COLUMN avatar_inicial TEXT DEFAULT ''`, () => {});
    });

    db.run(`CREATE TABLE IF NOT EXISTS salarios_roles (
        role_id TEXT PRIMARY KEY,
        monto REAL DEFAULT 0
    )`);
});

// Función auxiliar para registrar logs
async function enviarLogEconomia(guild, titulo, descripcion, color = 0xd97706) {
    if (!LOG_CHANNEL_ID) return;
    try {
        const canal = await guild.channels.fetch(LOG_CHANNEL_ID);
        if (canal && canal.type === ChannelType.GuildText) {
            const embed = new EmbedBuilder()
                .setTitle(`📊 LOG GENERAL • ${titulo}`)
                .setDescription(descripcion)
                .setColor(color)
                .setTimestamp();
            await canal.send({ embeds: [embed] });
        }
    } catch (e) {
        console.log("No se pudo enviar el log:", e);
    }
}

// Función para obtener o crear usuario en la BD
function obtenerUsuario(userId, callback) {
    db.get(`SELECT * FROM usuarios WHERE id = ?`, [userId], (err, row) => {
        if (!row) {
            db.run(`INSERT OR IGNORE INTO usuarios (id, efectivo, banco, prestamo_activo, ultimo_claim, verificado, roblox_user, roblox_id, avatar_inicial) VALUES (?, 0, 0, 0, 0, 0, '', '', '')`, [userId], () => {
                db.get(`SELECT * FROM usuarios WHERE id = ?`, [userId], (err, newRow) => {
                    callback(newRow || { id: userId, efectivo: 0, banco: 0, prestamo_activo: 0, ultimo_claim: 0, verificado: 0, roblox_user: '', roblox_id: '', avatar_inicial: '' });
                });
            });
        } else {
            callback(row);
        }
    });
}

// Función para obtener el ID de Roblox a partir del nombre de usuario (con reintentos y fix de headers)
async function obtenerRobloxUserId(username) {
    for (let intento = 1; intento <= 3; intento++) {
        try {
            const response = await axios.post('https://users.roblox.com/v1/usernames/users', {
                usernames: [username],
                excludeBannedUsers: true
            }, {
                headers: { 
                    'Content-Type': 'application/json',
                    'Accept': 'application/json',
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36'
                },
                timeout: 10000
            });
            if (response.data && response.data.data && response.data.data.length > 0) {
                return response.data.data[0].id;
            }
            break; 
        } catch (e) {
            console.error(`Intento ${intento} fallido al buscar el ID de usuario en Roblox:`, e.message);
            if (intento < 3) await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }
    return null;
}

// Función optimizada para obtener el thumbnail/headshot actual de Roblox con reintentos y fix de headers
async function obtenerAvatarRoblox(robloxUserId) {
    const url = `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${robloxUserId}&size=420x420&format=Png&isCircular=false`;
    for (let intento = 1; intento <= 3; intento++) {
        try {
            const response = await axios.get(url, { 
                headers: {
                    'Accept': 'application/json',
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36'
                },
                timeout: 10000 
            });
            if (response.data && response.data.data && response.data.data.length > 0) {
                return response.data.data[0].imageUrl;
            }
            break;
        } catch (e) {
            console.error(`Intento ${intento} fallido al consultar el thumbnail de Roblox:`, e.message);
            if (intento < 3) await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }
    return null;
}

// NOMBRES EXACTOS DE ROLES
const ROL_DNI = '🪪 | DNI Activo';
const ROL_LICENCIA_A = '🚗 | Licencia Clase A';
const ROL_LICENCIA_B = '🚙 | Licencia Clase B';
const ROL_LICENCIA_C = '🚚 | Licencia Clase C';
const ROL_POLICIA = '👮‍♂️ | Policía';
const ROL_SHERIFF = '⭐ | Sheriff';
const ROL_VERIFICADO = 'Verificado';          
const ROL_NO_VERIFICADO = 'No Verificado';    

client.once('ready', () => {
    console.log(`¡Bot conectado exitosamente como ${client.user.tag}!`);
});

// --- EVENTO: CUANDO UN USUARIO ENTRA AL SERVIDOR ---
client.on('guildMemberAdd', member => {
    db.run(`UPDATE usuarios SET verificado = 0 WHERE id = ?`, [member.id], (err) => {
        if (!err) {
            console.log(`[VERIFICACIÓN] El usuario ${member.user.tag} se unió. Se restableció su estado a no verificado por si requiere re-verificarse.`);
        }
    });
});

// --- COMANDOS DE TEXTO ---
client.on('messageCreate', async message => {
    if (message.author.bot) return;
    const args = message.content.trim().split(/ +/);
    const command = args.shift().toLowerCase();

    // 1. COMANDO DE VERIFICACIÓN
    if (command === '!verificar') {
        if (message.channel.id !== CANAL_VERIFICACION) {
            return message.reply(`❌ Este proceso de verificación solo se puede realizar en el canal <#${CANAL_VERIFICACION}>.`);
        }

        const robloxUser = args.join(' ');
        if (!robloxUser) {
            return message.reply('❌ Uso correcto: `!verificar [TuUsuarioDeRoblox]`');
        }

        const msgEspera = await message.reply('⏳ Verificando usuario en Roblox y tomando referencia del avatar actual...');

        const robloxId = await obtenerRobloxUserId(robloxUser);
        if (!robloxId) {
            return msgEspera.edit(`❌ No se encontró ningún usuario de Roblox con el nombre **"${robloxUser}"**. Revisa que esté bien escrito.`);
        }

        const avatarUrl = await obtenerAvatarRoblox(robloxId);
        if (!avatarUrl) {
            return msgEspera.edit('❌ Hubo un error al conectar con la API de Roblox para obtener tu avatar. Inténtalo de nuevo más tarde.');
        }

        obtenerUsuario(message.author.id, async (user) => {
            const tieneRolVerificado = message.member.roles.cache.some(r => r.name === ROL_VERIFICADO);

            if (user.verificado === 1 && tieneRolVerificado) {
                return msgEspera.edit('✅ ¡Ya te encuentras verificado en el servidor!');
            }

            db.run(`UPDATE usuarios SET roblox_user = ?, roblox_id = ?, avatar_inicial = ?, verificado = 0 WHERE id = ?`, [robloxUser, robloxId, avatarUrl, message.author.id], async () => {
                const embed = new EmbedBuilder()
                    .setColor(0xd97706)
                    .setTitle('🔐 Proceso de Verificación • The Black Empire')
                    .setDescription(`Cuenta de Roblox vinculada temporalmente: **${robloxUser}**.\n\n**Instrucciones:**\n1. Entra a **Roblox** y ve al editor de tu avatar.\n2. **Cámbiate cualquier cosa** (un accesorio, ropa, pelo, color, etc.).\n3. Una vez hecho el cambio, presiona el botón de **"Confirmar Verificación"** aquí abajo.`);

                const row = new ActionRowBuilder().addComponents(
                    new ButtonBuilder()
                        .setCustomId(`btn_verificar_${message.author.id}`)
                        .setLabel('Confirmar Verificación')
                        .setStyle(ButtonStyle.Success)
                        .setEmoji('✅')
                );

                await msgEspera.edit({ content: null, embeds: [embed], components: [row] });
            });
        });
        return;
    }

    // 2. COMANDOS DE ADMINISTRADOR
    if (message.member && message.member.permissions.has('Administrator')) {
        
        if (command === '!panels') {
            if (message.channel.id !== CANAL_DNI_LICENCIA) {
                return message.reply(`❌ Este comando solo se puede usar en el canal <#${CANAL_DNI_LICENCIA}>.`);
            }
            try {
                const rowDni = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId('btn_crear_dni').setLabel('Crear DNI').setStyle(ButtonStyle.Primary).setEmoji('🪪')
                );
                await message.channel.send({ content: '📌 **Panel de DNI Oficial**\nPresiona el botón para tramitar tu documento de identidad.', components: [rowDni] });

                const rowLicencia = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId('btn_licencia_a').setLabel('Licencia Clase A').setStyle(ButtonStyle.Success).setEmoji('🚗'),
                    new ButtonBuilder().setCustomId('btn_licencia_b').setLabel('Licencia Clase B (Req. 3 días)').setStyle(ButtonStyle.Secondary).setEmoji('🚙'),
                    new ButtonBuilder().setCustomId('btn_licencia_c').setLabel('Licencia Clase C (Req. 7 días)').setStyle(ButtonStyle.Danger).setEmoji('🚚')
                );
                await message.channel.send({ content: '📌 **Panel de Licencias de Conducir**\nSelecciona el tipo de licencia que deseas tramitar:', components: [rowLicencia] });

                await message.delete();
            } catch (error) { console.error("Error al enviar !panels:", error); }
        }

        if (command === '!policia' || command === '!multas') {
            if (message.channel.id !== CANAL_MULTAS) {
                return message.reply(`❌ Este comando solo se puede usar en el canal <#${CANAL_MULTAS}>.`);
            }
            try {
                const rowMultas = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId('btn_crear_multa').setLabel('Emitir Multa de Tránsito').setStyle(ButtonStyle.Danger).setEmoji('🚨')
                );
                await message.channel.send({ content: '🚨 **Panel Policial - Tránsito TBE**\nUso exclusivo para oficiales y fuerzas del orden.', components: [rowMultas] });
                await message.delete();
            } catch (error) { console.error("Error al enviar !policia:", error); }
        }

        if (command === '!panelprestamo') {
            if (message.channel.id !== CANAL_ECONOMIA) {
                return message.reply(`❌ Este comando solo se puede usar en el canal <#${CANAL_ECONOMIA}>.`);
            }
            try {
                const rowPrestamo = new ActionRowBuilder().addComponents(
                    new ButtonBuilder().setCustomId('btn_pedir_prestamo').setLabel('Solicitar Préstamo Bancario').setStyle(ButtonStyle.Primary).setEmoji('💳'),
                    new ButtonBuilder().setCustomId('btn_pagar_prestamo').setLabel('Pagar Préstamo Pendiente').setStyle(ButtonStyle.Success).setEmoji('💵')
                );
                await message.channel.send({ 
                    content: '🏦 **Buró de Crédito y Préstamos TBE**\nSolicita un préstamo acorde a tus ingresos y patrimonio (incluye 10% de comisión por interés) o paga tus deudas vigentes de forma segura.', 
                    components: [rowPrestamo] 
                });
                await message.delete();
            } catch (error) { console.error("Error al enviar panel de préstamo:", error); }
        }

        if (command === '!asignar') {
            const roleMention = message.mentions.roles.first();
            const monto = parseFloat(args[1]);

            if (!roleMention || isNaN(monto) || monto < 0) {
                return message.reply('❌ Uso correcto: `!asignar @Rol [monto adicional]`');
            }

            db.run(`INSERT OR REPLACE INTO salarios_roles (role_id, monto) VALUES (?, ?)`, [roleMention.id, monto], (err) => {
                if (err) return message.reply('❌ Error al guardar el salario adicional del rol.');
                message.reply(`✅ Salario adicional configurado para **${roleMention.name}**: **+$${monto}** al hacer claim.`);
                enviarLogEconomia(message.guild, "Configuración de Salario Extra", `<@${message.author.id}> configuró un bono de **+$${monto}** al rol ${roleMention.name}.`);
            });
        }

        if (command === '!dar') {
            const member = message.mentions.members.first();
            const monto = parseFloat(args[1]);

            if (!member || isNaN(monto) || monto <= 0) {
                return message.reply('❌ Uso correcto: `!dar @usuario [monto]`');
            }

            obtenerUsuario(member.id, () => {
                db.run(`UPDATE usuarios SET banco = banco + ? WHERE id = ?`, [monto, member.id], () => {
                    message.reply(`✅ Se acreditaron **$${monto}** al banco de <@${member.id}>.`);
                    enviarLogEconomia(message.guild, "Dinero Añadido (Admin)", `<@${message.author.id}> añadió **$${monto}** a la cuenta de <@${member.id}>.`);
                });
            });
        }

        if (command === '!quitar') {
            const member = message.mentions.members.first();
            const monto = parseFloat(args[1]);

            if (!member || isNaN(monto) || monto <= 0) {
                return message.reply('❌ Uso correcto: `!quitar @usuario [monto]`');
            }

            obtenerUsuario(member.id, () => {
                db.run(`UPDATE usuarios SET banco = MAX(0, banco - ?) WHERE id = ?`, [monto, member.id], () => {
                    message.reply(`✅ Se retiraron **$${monto}** de la cuenta de <@${member.id}>.`);
                    enviarLogEconomia(message.guild, "Dinero Retirado (Admin)", `<@${message.author.id}> retiró **$${monto}** de la cuenta de <@${member.id}>.`);
                });
            });
        }
    }

    // 3. COMANDOS GENERALES DE ECONOMÍA
    if ([ '!balance', '!bal', '!depositar', '!dep', '!retirar', '!withdraw', '!pagar', '!transferir', '!prestamo', '!claim', '!reclamar', '!top', '!baltop' ].includes(command)) {
        if (message.channel.id !== CANAL_ECONOMIA) {
            return message.reply(`❌ Los comandos de economía solo se pueden usar en el canal <#${CANAL_ECONOMIA}>.`);
        }
    }

    if (command === '!balance' || command === '!bal') {
        const target = message.mentions.members.first() || message.member;
        obtenerUsuario(target.id, (user) => {
            const patrimonio = user.efectivo + user.banco;
            const embed = new EmbedBuilder()
                .setColor(0xd97706)
                .setTitle(`💼 Balance Financiero • ${target.user.username}`)
                .addFields(
                    { name: '💵 Efectivo', value: `$${user.efectivo.toLocaleString()}`, inline: true },
                    { name: '🏦 Banco', value: `$${user.banco.toLocaleString()}`, inline: true },
                    { name: '💳 Préstamo Vigente', value: `$${user.prestamo_activo.toLocaleString()}`, inline: true },
                    { name: '💎 Patrimonio Total', value: `$${patrimonio.toLocaleString()}`, inline: false }
                )
                .setThumbnail(target.user.displayAvatarURL());
            message.reply({ embeds: [embed] });
        });
    }

    if (command === '!top' || command === '!baltop') {
        db.all(`SELECT id, (efectivo + banco) as patrimonio FROM usuarios ORDER BY patrimonio DESC LIMIT 10`, async (err, rows) => {
            if (err || !rows || rows.length === 0) {
                return message.reply('❌ Aún no hay registros en la economía del servidor.');
            }

            let descripcion = '';
            for (let i = 0; i < rows.length; i++) {
                const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `**#${i + 1}**`;
                descripcion += `${medal} <@${rows[i].id}> — **$${rows[i].patrimonio.toLocaleString()}**\n`;
            }

            const embed = new EmbedBuilder()
                .setColor(0xd97706)
                .setTitle('🏆 Top 10 • Usuarios Más Ricos de The Black Empire')
                .setDescription(descripcion)
                .setTimestamp();

            message.reply({ embeds: [embed] });
        });
    }

    if (command === '!claim' || command === '!reclamar') {
        obtenerUsuario(message.author.id, (user) => {
            const ahora = Date.now();
            const tiempoEspera = 24 * 60 * 60 * 1000;

            if (ahora - user.ultimo_claim < tiempoEspera) {
                const tiempoRestante = tiempoEspera - (ahora - user.ultimo_claim);
                const horasRestantes = Math.floor(tiempoRestante / (1000 * 60 * 60));
                const minutosRestantes = Math.floor((tiempoRestante % (1000 * 60 * 60)) / (1000 * 60));
                return message.reply(`⏱️ Ya has reclamado tu salario recientemente. Podrás volver a reclamarlo en **${horasRestantes} horas y ${minutosRestantes} minutos**.`);
            }

            let salarioTotal = 1500;
            let desglose = "• Salario Base: $1,500\n";

            db.all(`SELECT * FROM salarios_roles`, (err, salariosRoles) => {
                if (!err && salariosRoles) {
                    salariosRoles.forEach(item => {
                        if (message.member.roles.cache.has(item.role_id)) {
                            salarioTotal += item.monto;
                            const rolObj = message.guild.roles.cache.get(item.role_id);
                            const nombreRol = rolObj ? rolObj.name : "Rol";
                            desglose += `• Bono por rol (${nombreRol}): +$${item.monto.toLocaleString()}\n`;
                        }
                    });
                }

                db.run(`UPDATE usuarios SET banco = banco + ?, ultimo_claim = ? WHERE id = ?`, [salarioTotal, ahora, message.author.id], (updateErr) => {
                    if (updateErr) {
                        console.error("Error al actualizar el claim:", updateErr);
                        return message.reply("❌ Hubo un error al procesar tu salario en la base de datos.");
                    }

                    const embed = new EmbedBuilder()
                        .setColor(0x22c55e)
                        .setTitle(`💵 ¡Salario Reclamado Exitosamente!`)
                        .setDescription(`Has recibido tu pago diario directamente en tu cuenta bancaria.\n\n**Total acreditado:** $${salarioTotal.toLocaleString()}\n\n**Desglose:**\n${desglose}`)
                        .setTimestamp();
                    
                    message.reply({ embeds: [embed] });
                    enviarLogEconomia(message.guild, "Salario Reclamado (!claim)", `<@${message.author.id}> reclamó sus salario diario por un total de **$${salarioTotal.toLocaleString()}**.`);
                });
            });
        });
    }

    if (command === '!depositar' || command === '!dep') {
        const cantidadArg = args[0];
        if (!cantidadArg) return message.reply('❌ Especifica cuánto deseas depositar (`!depositar 500` o `!depositar all`).');

        obtenerUsuario(message.author.id, (user) => {
            let monto = cantidadArg.toLowerCase() === 'all' ? user.efectivo : parseFloat(cantidadArg);

            if (isNaN(monto) || monto <= 0) return message.reply('❌ Cantidad inválida.');
            if (user.efectivo < monto) return message.reply('❌ No tienes suficiente efectivo.');

            db.run(`UPDATE usuarios SET efectivo = efectivo - ?, banco = banco + ? WHERE id = ?`, [monto, monto, message.author.id], () => {
                message.reply(`✅ Has depositado **$${monto.toLocaleString()}** en tu banco.`);
                enviarLogEconomia(message.guild, "Depósito Bancario", `<@${message.author.id}> depositó **$${monto.toLocaleString()}**.`);
            });
        });
    }

    if (command === '!retirar' || command === '!withdraw') {
        const cantidadArg = args[0];
        if (!cantidadArg) return message.reply('❌ Especifica cuánto deseas retirar (`!retirar 500` o `!retirar all`).');

        obtenerUsuario(message.author.id, (user) => {
            let monto = cantidadArg.toLowerCase() === 'all' ? user.banco : parseFloat(cantidadArg);

            if (isNaN(monto) || monto <= 0) return message.reply('❌ Cantidad inválida.');
            if (user.banco < monto) return message.reply('❌ No tienes suficiente dinero en el banco.');

            db.run(`UPDATE usuarios SET banco = banco - ?, efectivo = efectivo + ? WHERE id = ?`, [monto, monto, message.author.id], () => {
                message.reply(`✅ Has retirado **$${monto.toLocaleString()}** a efectivo.`);
                enviarLogEconomia(message.guild, "Retiro Bancario", `<@${message.author.id}> retiró **$${monto.toLocaleString()}**.`);
            });
        });
    }

    if (command === '!pagar' || command === '!transferir') {
        const member = message.mentions.members.first();
        const monto = parseFloat(args[1]);

        if (!member || isNaN(monto) || monto <= 0) {
            return message.reply('❌ Uso correcto: `!pagar @usuario [monto]`');
        }
        if (member.id === message.author.id) return message.reply('❌ No te puedes pagar a ti mismo.');

        obtenerUsuario(message.author.id, (remitente) => {
            if (remitente.efectivo < monto) return message.reply('❌ No tienes suficiente efectivo.');

            obtenerUsuario(member.id, () => {
                db.serialize(() => {
                    db.run(`UPDATE usuarios SET efectivo = efectivo - ? WHERE id = ?`, [monto, message.author.id]);
                    db.run(`UPDATE usuarios SET efectivo = efectivo + ? WHERE id = ?`, [monto, member.id]);
                    message.reply(`✅ Has transferido **$${monto.toLocaleString()}** a <@${member.id}>.`);
                    enviarLogEconomia(message.guild, "Transferencia", `<@${message.author.id}> pagó **$${monto.toLocaleString()}** a <@${member.id}>.`);
                });
            });
        });
    }

    if (command === '!prestamo') {
        const montoSolicitado = parseFloat(args[0]);
        if (isNaN(montoSolicitado) || montoSolicitado <= 0) return message.reply('❌ Indica la cantidad que deseas solicitar (Ej: `!prestamo 10000`).');

        obtenerUsuario(message.author.id, (user) => {
            if (user.prestamo_activo > 0) {
                return message.reply(`❌ Ya tienes un préstamo activo de **$${user.prestamo_activo.toLocaleString()}**. Debes pagarlo antes de solicitar otro.`);
            }

            const patrimonio = user.efectivo + user.banco;
            const limiteMaximo = Math.max(5000, patrimonio * 0.5); 

            if (montoSolicitado > limiteMaximo) {
                return message.reply(`❌ El banco ha denegado tu solicitud. Tu patrimonio actual es de $${patrimonio.toLocaleString()} y tu límite de crédito permitido es de **$${limiteMaximo.toLocaleString()}**.`);
            }

            const montoConComision = Math.round(montoSolicitado * 1.10);

            db.run(`UPDATE usuarios SET banco = banco + ?, prestamo_activo = ? WHERE id = ?`, [montoSolicitado, montoConComision, message.author.id], () => {
                message.reply(`✅ Préstamo aprobado por **$${montoSolicitado.toLocaleString()}** (Se aplicó una comisión del 10% por interés, deberás pagar un total de **$${montoConComision.toLocaleString()}**). Los fondos fueron depositados en tu cuenta bancaria.`);
                enviarLogEconomia(message.guild, "Préstamo Otorgado", `<@${message.author.id}> solicitó un préstamo de **$${montoSolicitado.toLocaleString()}** (Deuda total con 10% de comisión: **$${montoConComision.toLocaleString()}**).`);
            });
        });
    }
});

// --- INTERACCIONES (BOTONES Y MODALES) ---
client.on('interactionCreate', async interaction => {
    try {
        if (interaction.channelId) {
            if ([ CANAL_ECONOMIA, CANAL_DNI_LICENCIA, CANAL_MULTAS, CANAL_VERIFICACION ].includes(interaction.channelId)) {
                
                if (interaction.customId?.startsWith('btn_verificar_')) {
                    if (interaction.channelId !== CANAL_VERIFICACION) {
                        return await interaction.reply({ content: `❌ Este proceso de verificación solo se puede realizar en el canal <#${CANAL_VERIFICACION}>.`, flags: 64 });
                    }
                    const userIdBoton = interaction.customId.replace('btn_verificar_', '');
                    if (interaction.user.id !== userIdBoton) {
                        return await interaction.reply({ content: '❌ Este botón de verificación no te pertenece. Debes usar el comando `!verificar [tu_usuario]` para generar tu propio panel.', flags: 64 });
                    }
                }

                if (['btn_crear_dni', 'btn_licencia_a', 'btn_licencia_b', 'btn_licencia_c', 'modal_dni', 'modal_licencia'].some(id => interaction.customId?.includes(id)) && interaction.channelId !== CANAL_DNI_LICENCIA) {
                    return await interaction.reply({ content: `❌ Este trámite solo se puede realizar en el canal <#${CANAL_DNI_LICENCIA}>.`, flags: 64 });
                }

                if ((interaction.customId === 'btn_crear_multa' || interaction.customId === 'modal_multa') && interaction.channelId !== CANAL_MULTAS) {
                    return await interaction.reply({ content: `❌ El panel de multas solo se puede usar en el canal <#${CANAL_MULTAS}>.`, flags: 64 });
                }

                if ((interaction.customId?.includes('prestamo')) && interaction.channelId !== CANAL_ECONOMIA) {
                    return await interaction.reply({ content: `❌ Las gestiones de préstamos se realizan en el canal <#${CANAL_ECONOMIA}>.`, flags: 64 });
                }
            }
        }

        // --- GESTIÓN DE BOTÓN DE CONFIRMAR VERIFICACIÓN ---
        if (interaction.isButton() && interaction.customId.startsWith('btn_verificar_')) {
            await interaction.deferReply({ flags: 64 });

            obtenerUsuario(interaction.user.id, async (user) => {
                if (!user.roblox_id || !user.avatar_inicial) {
                    return await interaction.editReply('❌ Primero debes usar el comando `!verificar [usuario_roblox]`.');
                }

                const avatarActual = await obtenerAvatarRoblox(user.roblox_id);
                if (!avatarActual) {
                    return await interaction.editReply('❌ No se pudo comprobar tu avatar con la API de Roblox en este momento. Inténtalo de nuevo en unos segundos.');
                }

                if (avatarActual === user.avatar_inicial) {
                    return await interaction.editReply('❌ **No se detectó ningún cambio:** Tu avatar sigue exactamente igual que cuando usaste el comando. Entra a Roblox, modifícale algo (ropa, accesorio, pelo, etc.) y vuelve a presionar este botón.');
                }

                db.run(`UPDATE usuarios SET verificado = 1 WHERE id = ?`, [interaction.user.id], async () => {
                    try {
                        const member = interaction.member;

                        const rolVerif = interaction.guild.roles.cache.find(r => r.name === ROL_VERIFICADO);
                        const rolNoVerif = interaction.guild.roles.cache.find(r => r.name === ROL_NO_VERIFICADO);

                        if (rolVerif) await member.roles.add(rolVerif);
                        if (rolNoVerif && member.roles.cache.has(rolNoVerif.id)) await member.roles.remove(rolNoVerif);

                        const nombreBase = member.user.username;
                        const nuevoApodo = `${nombreBase} (${user.roblox_user})`;
                        await member.setNickname(nuevoApodo).catch(err => console.log("No se pudo cambiar el apodo:", err));

                        await interaction.editReply(`🎉 ¡Verificación exitosa! Se detectó el cambio en tu avatar de Roblox. Se te ha asignado el rol correspondiente y tu apodo ha sido actualizado a **${nuevoApodo}**.`);
                        enviarLogEconomia(interaction.guild, "Usuario Verificado", `<@${interaction.user.id}> completó su verificación vinculándose con la cuenta de Roblox: **${user.roblox_user}**.`);
                    } catch (e) {
                        console.error("Error al aplicar roles/apodo de verificación:", e);
                        await interaction.editReply('✅ Verificación registrada en la base de datos, pero hubo un error al actualizar tus roles o tu apodo automáticamente.');
                    }
                });
            });
        }

        if (interaction.isButton() && interaction.customId === 'btn_crear_dni') {
            const modal = new ModalBuilder().setCustomId('modal_dni').setTitle('Formulario de DNI - TBE');
            modal.addComponents(
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('nombre').setLabel('Nombre').setStyle(TextInputStyle.Short).setRequired(true)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('apellido').setLabel('Apellido').setStyle(TextInputStyle.Short).setRequired(true)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('edad').setLabel('Edad').setStyle(TextInputStyle.Short).setRequired(true)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('nacionalidad').setLabel('Nacionalidad').setStyle(TextInputStyle.Short).setRequired(true)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('roblox').setLabel('Usuario de Roblox').setStyle(TextInputStyle.Short).setRequired(true))
            );
            return await interaction.showModal(modal);
        }

        if (interaction.isButton() && interaction.customId.startsWith('btn_licencia_')) {
            const tipoClase = interaction.customId.replace('btn_licencia_', '').toUpperCase();
            const member = interaction.member;
            const diasEnServidor = Math.floor((Date.now() - member.joinedTimestamp) / (1000 * 60 * 60 * 24));

            if (tipoClase === 'B' && diasEnServidor < 3) {
                return await interaction.reply({ content: `❌ Necesitas al menos **3 días** en el servidor para la Licencia B.`, flags: 64 });
            }
            if (tipoClase === 'C' && diasEnServidor < 7) {
                return await interaction.reply({ content: `❌ Necesitas al menos **7 días** en el servidor para la Licencia C.`, flags: 64 });
            }

            const modal = new ModalBuilder().setCustomId(`modal_licencia_${tipoClase}`).setTitle(`Licencia Clase ${tipoClase} - TBE`);
            modal.addComponents(
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('nombre').setLabel('Nombre y Apellido').setStyle(TextInputStyle.Short).setRequired(true)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('edad').setLabel('Edad').setStyle(TextInputStyle.Short).setRequired(true)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('vigencia').setLabel('Vigencia').setStyle(TextInputStyle.Short).setRequired(true)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('roblox').setLabel('Usuario de Roblox').setStyle(TextInputStyle.Short).setRequired(true))
            );
            return await interaction.showModal(modal);
        }

        if (interaction.isButton() && interaction.customId === 'btn_pedir_prestamo') {
            const modal = new ModalBuilder().setCustomId('modal_pedir_prestamo').setTitle('Solicitud de Préstamo Bancario');
            modal.addComponents(
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('monto_prestamo').setLabel('Monto que deseas solicitar ($)').setStyle(TextInputStyle.Short).setPlaceholder('Ej: 10000').setRequired(true))
            );
            return await interaction.showModal(modal);
        }

        if (interaction.isButton() && interaction.customId === 'btn_pagar_prestamo') {
            await interaction.deferReply({ flags: 64 });
            obtenerUsuario(interaction.user.id, (user) => {
                if (user.prestamo_activo <= 0) {
                    return interaction.editReply('❌ No tienes ningún préstamo pendiente por pagar.');
                }
                if (user.banco < user.prestamo_activo) {
                    return interaction.editReply(`❌ No tienes suficiente dinero en el banco para pagar tu deuda. Tu préstamo pendiente con comisión es de **$${user.prestamo_activo.toLocaleString()}**.`);
                }

                let deuda = user.prestamo_activo;
                db.run(`UPDATE usuarios SET banco = banco - ?, prestamo_activo = 0 WHERE id = ?`, [deuda, interaction.user.id], () => {
                    interaction.editReply(`✅ Has pagado exitosamente tu préstamo por un total de **$${deuda.toLocaleString()}**.`);
                    enviarLogEconomia(interaction.guild, "Préstamo Pagado", `<@${interaction.user.id}> liquidó por completo su préstamo de **$${deuda.toLocaleString()}**.`);
                });
            });
        }

        // --- GESTIÓN DEL BOTÓN DE MULTAS ---
        if (interaction.isButton() && interaction.customId === 'btn_crear_multa') {
            const member = interaction.member;
            const tienePermiso = member.roles.cache.some(r => r.name === ROL_POLICIA || r.name === ROL_SHERIFF) || member.permissions.has('Administrator');

            if (!tienePermiso) {
                return await interaction.reply({ content: '❌ No tienes el rango autorizado (**Policía** o **Sheriff**) para emitir multas.', flags: 64 });
            }

            const modal = new ModalBuilder().setCustomId('modal_multa').setTitle('Emitir Boleta de Infracción - TBE');
            modal.addComponents(
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('infractor').setLabel('Discord (@User) y Roblox del Infractor').setStyle(TextInputStyle.Short).setPlaceholder('@User / RobloxUser').setRequired(true)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('vehiculo_placa').setLabel('Vehículo y Placas').setStyle(TextInputStyle.Short).setPlaceholder('Ej: Sultan / ABC-123').setRequired(true)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('motivo').setLabel('Motivo y Lugar de la infracción').setStyle(TextInputStyle.Paragraph).setRequired(true)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('cantidad').setLabel('Monto a pagar ($)').setStyle(TextInputStyle.Short).setPlaceholder('Ej: 5000').setRequired(true)),
                new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('oficial_info').setLabel('Oficial y Número de Placa').setStyle(TextInputStyle.Short).setPlaceholder('Ej: Of. Miller #402').setRequired(true))
            );
            return await interaction.showModal(modal);
        }

        if (interaction.isModalSubmit() && interaction.customId === 'modal_pedir_prestamo') {
            await interaction.deferReply({ flags: 64 });
            const montoSolicitado = parseFloat(interaction.fields.getTextInputValue('monto_prestamo'));

            if (isNaN(montoSolicitado) || montoSolicitado <= 0) {
                return await interaction.editReply('❌ Cantidad ingresada inválida.');
            }

            obtenerUsuario(interaction.user.id, (user) => {
                if (user.prestamo_activo > 0) {
                    return interaction.editReply(`❌ Ya tienes un préstamo activo de **$${user.prestamo_activo.toLocaleString()}**. Debes pagarlo primero.`);
                }

                const patrimonio = user.efectivo + user.banco;
                const limiteMaximo = Math.max(5000, patrimonio * 0.5);

                if (montoSolicitado > limiteMaximo) {
                    return interaction.editReply(`❌ Solicitud rechazada por el Buró de Crédito. Tu patrimonio actual es de $${patrimonio.toLocaleString()} y el límite máximo aprobado es de **$${limiteMaximo.toLocaleString()}**.`);
                }

                const montoConComision = Math.round(montoSolicitado * 1.10);

                db.run(`UPDATE usuarios SET banco = banco + ?, prestamo_activo = ? WHERE id = ?`, [montoSolicitado, montoConComision, interaction.user.id], () => {
                    interaction.editReply(`✅ Préstamo aprobado por **$${montoSolicitado.toLocaleString()}** (Con 10% de comisión por interés, adeudarás **$${montoConComision.toLocaleString()}**). Los fondos fueron depositados en tu banco.`);
                    enviarLogEconomia(interaction.guild, "Préstamo Otorgado", `<@${interaction.user.id}> obtuvo un préstamo de **$${montoSolicitado.toLocaleString()}** (Deuda total: **$${montoConComision.toLocaleString()}**).`);
                });
            });
        }

        if (interaction.isModalSubmit() && interaction.customId === 'modal_dni') {
            await interaction.deferReply();
            const nombre = interaction.fields.getTextInputValue('nombre');
            const apellido = interaction.fields.getTextInputValue('apellido');
            const edad = interaction.fields.getTextInputValue('edad');
            const nacionalidad = interaction.fields.getTextInputValue('nacionalidad');
            const roblox = interaction.fields.getTextInputValue('roblox');
            const dniNum = Math.floor(1000 + Math.random() * 9000);

            const canvas = Canvas.createCanvas(850, 520);
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#f8fafc'; ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = '#111827'; ctx.fillRect(0, 0, canvas.width, 95);
            ctx.fillStyle = '#d97706'; ctx.fillRect(0, 90, canvas.width, 5);
            ctx.fillStyle = '#ffffff'; ctx.font = 'bold 26px sans-serif';
            ctx.fillText('THE BLACK EMPIRE • DOCUMENTO DE IDENTIDAD', 30, 58);

            try {
                const avatar = await Canvas.loadImage(interaction.user.displayAvatarURL({ extension: 'png', size: 256 }));
                ctx.drawImage(avatar, 40, 140, 200, 200);
                ctx.strokeStyle = '#d97706'; ctx.lineWidth = 4; ctx.strokeRect(40, 140, 200, 200);
            } catch (e) {}

            ctx.fillStyle = '#64748b'; ctx.font = 'bold 16px sans-serif';
            ctx.fillText('APELLIDOS Y NOMBRES:', 270, 145);
            ctx.fillText('EDAD:', 270, 215);
            ctx.fillText('NACIONALIDAD:', 270, 285);
            ctx.fillText('USUARIO ROBLOX:', 270, 355);
            ctx.fillText(`DOCUMENTO N° ${dniNum}`, 270, 435);

            ctx.fillStyle = '#0f172a'; ctx.font = 'bold 22px sans-serif';
            ctx.fillText(`${apellido}, ${nombre}`, 270, 175);
            ctx.fillText(`${edad} años`, 270, 245);
            ctx.fillText(nacionalidad, 270, 315);
            ctx.fillText(`@${roblox}`, 270, 385);

            const attachment = new AttachmentBuilder(canvas.toBuffer(), { name: 'dni_dorado.png' });
            const embed = new EmbedBuilder().setColor(0xd97706).setTitle('🪪 DNI Emitido').setImage('attachment://dni_dorado.png');
            await interaction.editReply({ embeds: [embed], files: [attachment] });

            try {
                const role = interaction.guild.roles.cache.find(r => r.name === ROL_DNI);
                if (role) await interaction.member.roles.add(role);
            } catch (err) {}
        }

        if (interaction.isModalSubmit() && interaction.customId.startsWith('modal_licencia_')) {
            await interaction.deferReply();
            const tipoClase = interaction.customId.replace('modal_licencia_', '');
            const nombre = interaction.fields.getTextInputValue('nombre');
            const edad = interaction.fields.getTextInputValue('edad');
            const vigencia = interaction.fields.getTextInputValue('vigencia');
            const roblox = interaction.fields.getTextInputValue('roblox');
            const licenciaNum = Math.floor(10000 + Math.random() * 90000);

            const canvas = Canvas.createCanvas(850, 480);
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#f8fafc'; ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = '#111827'; ctx.fillRect(0, 0, canvas.width, 85);
            ctx.fillStyle = '#d97706'; ctx.fillRect(0, 80, canvas.width, 5);
            ctx.fillStyle = '#ffffff'; ctx.font = 'bold 24px sans-serif';
            ctx.fillText(`LICENCIA DE CONDUCIR • CLASE ${tipoClase}`, 30, 50);

            try {
                const avatar = await Canvas.loadImage(interaction.user.displayAvatarURL({ extension: 'png', size: 256 }));
                ctx.drawImage(avatar, 40, 120, 180, 180);
                ctx.strokeStyle = '#d97706'; ctx.lineWidth = 4; ctx.strokeRect(40, 120, 180, 180);
            } catch (e) {}

            ctx.fillStyle = '#64748b'; ctx.font = 'bold 16px sans-serif';
            ctx.fillText('CONDUCTOR:', 250, 135);
            ctx.fillText('EDAD:', 250, 200);
            ctx.fillText('TIPO DE PERMISO:', 250, 265);
            ctx.fillText('VIGENCIA:', 250, 330);
            ctx.fillText(`LICENCIA N° ${licenciaNum}`, 250, 410);

            ctx.fillStyle = '#0f172a'; ctx.font = 'bold 20px sans-serif';
            ctx.fillText(nombre, 250, 165);
            ctx.fillText(`${edad} años`, 250, 230);
            ctx.fillText(`Clase ${tipoClase} - Autorizado TBE`, 250, 295);
            ctx.fillText(vigencia, 250, 360);

            const attachment = new AttachmentBuilder(canvas.toBuffer(), { name: 'licencia_dorada.png' });
            const embed = new EmbedBuilder().setColor(0xd97706).setTitle(`🚗 Licencia Clase ${tipoClase} Emitida`).setImage('attachment://licencia_dorada.png');
            await interaction.editReply({ embeds: [embed], files: [attachment] });

            try {
                let rolNombre = tipoClase === 'A' ? ROL_LICENCIA_A : tipoClase === 'B' ? ROL_LICENCIA_B : ROL_LICENCIA_C;
                const role = interaction.guild.roles.cache.find(r => r.name === rolNombre);
                if (role) await interaction.member.roles.add(role);
            } catch (err) {}
        }

        if (interaction.isModalSubmit() && interaction.customId === 'modal_multa') {
            await interaction.deferReply();
            const infractorInput = interaction.fields.getTextInputValue('infractor');
            const vehiculoPlaca = interaction.fields.getTextInputValue('vehiculo_placa');
            const motivoLugar = interaction.fields.getTextInputValue('motivo');
            const cantidad = parseFloat(interaction.fields.getTextInputValue('cantidad')) || 0;
            const oficialInfo = interaction.fields.getTextInputValue('oficial_info');
            const folioNum = Math.floor(100000 + Math.random() * 900000);

            let discordIdLimpio = infractorInput.replace(/<@!?&?(\d+)>/g, '$1').trim();

            if (discordIdLimpio && !isNaN(cantidad)) {
                obtenerUsuario(discordIdLimpio, (user) => {
                    let nuevoBanco = user.banco;
                    let nuevoEfectivo = user.efectivo;
                    if (nuevoBanco >= cantidad) {
                        nuevoBanco -= cantidad;
                    } else {
                        let resto = cantidad - nuevoBanco;
                        nuevoBanco = 0;
                        nuevoEfectivo = Math.max(0, nuevoEfectivo - resto);
                    }
                    db.run(`UPDATE usuarios SET banco = ?, efectivo = ? WHERE id = ?`, [nuevoBanco, nuevoEfectivo, discordIdLimpio]);
                });
            }

            const canvas = Canvas.createCanvas(850, 560);
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#f8fafc'; ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = '#111827'; ctx.fillRect(0, 0, canvas.width, 90);
            ctx.fillStyle = '#dc2626'; ctx.fillRect(0, 85, canvas.width, 5);
            ctx.fillStyle = '#ffffff'; ctx.font = 'bold 24px sans-serif';
            ctx.fillText(`DEPARTAMENTO DE TRÁNSITO • BOLETA DE INFRACCIÓN`, 30, 52);

            ctx.fillStyle = '#64748b'; ctx.font = 'bold 15px sans-serif';
            ctx.fillText('INFRACTOR:', 40, 130);
            ctx.fillText('VEHÍCULO Y PLACAS:', 40, 190);
            ctx.fillText('MOTIVO Y LUGAR:', 40, 250);
            ctx.fillText('MONTO A PAGAR:', 450, 130);
            ctx.fillText('OFICIAL Y PLACA:', 450, 190);
            ctx.fillText(`FOLIO N° ${folioNum}`, 450, 480);

            ctx.fillStyle = '#0f172a'; ctx.font = 'bold 20px sans-serif';
            ctx.fillText(infractorInput, 40, 155);
            ctx.fillText(vehiculoPlaca, 40, 215);

            ctx.font = '18px sans-serif'; ctx.fillStyle = '#1e293b';
            ctx.fillText(motivoLugar, 40, 280, 750);

            ctx.fillStyle = '#dc2626'; ctx.font = 'bold 24px sans-serif';
            ctx.fillText(`$${cantidad.toLocaleString()} USD`, 450, 160);

            ctx.fillStyle = '#0f172a'; ctx.font = 'bold 18px sans-serif';
            ctx.fillText(oficialInfo, 450, 215);

            const attachment = new AttachmentBuilder(canvas.toBuffer(), { name: 'boleta_multa.png' });
            const embed = new EmbedBuilder()
                .setColor(0xdc2626)
                .setTitle(`🚨 Infracción de Tránsito Registrada`)
                .setDescription(`Boleta oficial emitida a <@${discordIdLimpio}> – **Folio #${folioNum}**\n\n**Monto descontado:** $${cantidad.toLocaleString()} | **Detalle:** ${motivoLugar}`)
                .setImage('attachment://boleta_multa.png');

            await interaction.editReply({ embeds: [embed], files: [attachment] });
            enviarLogEconomia(interaction.guild, "Infracción / Multa Emitida", `El oficial **${oficialInfo}** multó a <@${discordIdLimpio}> por **$${cantidad.toLocaleString()}**. Motivo: *${motivoLugar}*`);
        }
    } catch (error) {
        console.error("Error en interactionCreate:", error);
    }
});

// --- SERVIDOR WEB EXPRESS (Para mantener vivo el bot en Render) ---
const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
  res.send('¡El bot de The Black Empire RP está activo y funcionando 24/7!');
});

app.listen(PORT, () => {
  console.log(`Servidor web corriendo en el puerto ${PORT}`);
});

client.login(TOKEN);