require("dotenv").config();

const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");

const { PrismaClient } = require("@prisma/client");
const { GoogleGenAI } = require("@google/genai");

const app = express();
const prisma = new PrismaClient();

const PORT = process.env.PORT || 5000;

// Middleware
app.use(
    cors({
        origin: "http://localhost:5173",
        credentials: true,
    })
);

app.use(express.json());
app.use(cookieParser());
// Check browser requests that change data
app.use((req, res, next) => {
    const methodsThatChangeData = ["POST", "PUT", "PATCH", "DELETE"];

    if (!methodsThatChangeData.includes(req.method)) {
        return next();
    }

    const origin = req.get("Origin");

    // Allow non-browser tools such as PowerShell,
    // which normally do not send an Origin header.
    if (!origin) {
        return next();
    }

    if (origin !== "http://localhost:5173") {
        return res.status(403).json({
            error: "Request origin is not allowed.",
        });
    }

    next();
});
// Validate an optional GitHub repository URL
function validateGithubUrl(value) {
    if (value === undefined || value === null || value === "") {
        return true;
    }

    if (typeof value !== "string" || value.length > 500) {
        return false;
    }

    try {
        const url = new URL(value);

        return (
            url.protocol === "https:" &&
            url.hostname === "github.com" &&
            url.pathname.split("/").filter(Boolean).length >= 2
        );
    } catch {
        return false;
    }
}
// Initialize Gemini AI
let ai = null;

if (process.env.GEMINI_API_KEY) {
    ai = new GoogleGenAI({
        apiKey: process.env.GEMINI_API_KEY,
    });

    console.log("Gemini AI configured successfully.");
} else {
    console.warn(
        "GEMINI_API_KEY is missing. AI analysis will not work."
    );
}

// Home route
app.get("/", (req, res) => {
    res.send("Welcome to DevFlow AI Backend!");
});
// --------------------------------------------------
// USER REGISTRATION
// --------------------------------------------------

app.post("/api/auth/register", async (req, res) => {
    try {
        const { name, email, password } = req.body || {};

        // Check that all fields are present and valid
        if (
            typeof name !== "string" ||
            !name.trim() ||
            typeof email !== "string" ||
            !email.trim() ||
            typeof password !== "string"
        ) {
            return res.status(400).json({
                error: "Name, email, and password are required.",
            });
        }

        const cleanName = name.trim();
        const cleanEmail = email.trim().toLowerCase();

        // Basic email format check
        const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

        if (!emailPattern.test(cleanEmail)) {
            return res.status(400).json({
                error: "Please enter a valid email address.",
            });
        }

        // bcrypt uses at most 72 bytes of a password
        if (
            password.length < 8 ||
            Buffer.byteLength(password, "utf8") > 72
        ) {
            return res.status(400).json({
                error:
                    "Password must be at least 8 characters and no more than 72 bytes.",
            });
        }

        // Check whether this email is already registered
        const existingUser = await prisma.user.findUnique({
            where: {
                email: cleanEmail,
            },
        });

        if (existingUser) {
            return res.status(409).json({
                error: "An account with this email already exists.",
            });
        }

        // Hash the password before storing it
        const passwordHash = await bcrypt.hash(password, 12);

        // Role is set by the server, not chosen by the user
        const user = await prisma.user.create({
            data: {
                name: cleanName,
                email: cleanEmail,
                passwordHash: passwordHash,
                role: "TESTER",
            },
            select: {
                id: true,
                name: true,
                email: true,
                role: true,
                createdAt: true,
            },
        });

        return res.status(201).json({
            message: "Registration successful.",
            user: user,
        });
    } catch (error) {
        // Handles a duplicate email if two requests arrive together
        if (error.code === "P2002") {
            return res.status(409).json({
                error: "An account with this email already exists.",
            });
        }

        console.error("Registration error:", error);

        return res.status(500).json({
            error: "Registration failed. Please try again.",
        });
    }
});
// --------------------------------------------------
// USER LOGIN
// --------------------------------------------------

app.post("/api/auth/login", async (req, res) => {
    try {
        const { email, password } = req.body || {};

        // Check that email and password were provided
        if (
            typeof email !== "string" ||
            !email.trim() ||
            typeof password !== "string" ||
            !password
        ) {
            return res.status(400).json({
                error: "Email and password are required.",
            });
        }

        const cleanEmail = email.trim().toLowerCase();

        // Find the user by email
        const user = await prisma.user.findUnique({
            where: {
                email: cleanEmail,
            },
        });

        // Do not reveal whether the email or password was incorrect
        if (!user) {
            return res.status(401).json({
                error: "Invalid email or password.",
            });
        }

        // Compare the entered password with the stored hash
        const passwordMatches = await bcrypt.compare(
            password,
            user.passwordHash
        );

        if (!passwordMatches) {
            return res.status(401).json({
                error: "Invalid email or password.",
            });
        }

        // Make sure the secret is configured
        if (!process.env.JWT_SECRET) {
            console.error("JWT_SECRET is not configured.");

            return res.status(500).json({
                error: "Login is temporarily unavailable.",
            });
        }

        // Create a token containing the user's ID
        const token = jwt.sign(
            { userId: user.id },
            process.env.JWT_SECRET,
            { expiresIn: "1d" }
        );

        // Store the token in an HTTP-only cookie
        res.cookie("token", token, {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: "lax",
            maxAge: 24 * 60 * 60 * 1000,
        });

        return res.status(200).json({
            message: "Login successful.",
            user: {
                id: user.id,
                name: user.name,
                email: user.email,
                role: user.role,
            },
        });
    } catch (error) {
        console.error("Login error:", error);

        return res.status(500).json({
            error: "Login failed. Please try again.",
        });
    }
});


// --------------------------------------------------
// AUTHENTICATION MIDDLEWARE
// --------------------------------------------------

async function authenticateUser(req, res, next) {
    try {
        // Read the JWT from the cookie
        const token = req.cookies?.token;

        if (!token) {
            return res.status(401).json({
                error: "Please log in to continue.",
            });
        }

        if (!process.env.JWT_SECRET) {
            console.error("JWT_SECRET is not configured.");

            return res.status(500).json({
                error: "Authentication is temporarily unavailable.",
            });
        }

        let decoded;

        try {
            // Verify that the token is valid and not expired
            decoded = jwt.verify(token, process.env.JWT_SECRET);
        } catch {
            return res.status(401).json({
                error: "Your session is invalid or has expired. Please log in again.",
            });
        }

        if (!Number.isInteger(decoded.userId) || decoded.userId <= 0) {
            return res.status(401).json({
                error: "Invalid session. Please log in again.",
            });
        }

        // Get the current user and role from the database
        const user = await prisma.user.findUnique({
            where: {
                id: decoded.userId,
            },
            select: {
                id: true,
                name: true,
                email: true,
                role: true,
            },
        });


        if (!user) {
            return res.status(401).json({
                error: "User not found. Please log in again.",
            });
        }

        // Make the user available to the next route
        req.user = user;
        next();
    } catch (error) {
        console.error("Authentication error:", error);

        return res.status(500).json({
            error: "Unable to verify your session.",
        });
    }
}
// --------------------------------------------------
// ROLE-BASED AUTHORIZATION MIDDLEWARE
// --------------------------------------------------

function allowRoles(...allowedRoles) {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({
                error: "Please log in to continue.",
            });
        }

        if (!allowedRoles.includes(req.user.role)) {
            return res.status(403).json({
                error: "You do not have permission to perform this action.",
            });
        }

        next();
    };
}

// --------------------------------------------------
// CURRENT LOGGED-IN USER
// --------------------------------------------------

app.get("/api/auth/me", authenticateUser, (req, res) => {
    return res.status(200).json({
        user: req.user,
    });
});

// --------------------------------------------------
// USER LOGOUT
// --------------------------------------------------

app.post("/api/auth/logout", (req, res) => {
    res.clearCookie("token", {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
    });

    return res.status(200).json({
        message: "Logged out successfully.",
    });
});
// Require login for bug and GitHub API routes
app.use("/api/bugs", authenticateUser);
app.use("/api/github", authenticateUser);

// --------------------------------------------------
// ADMIN: VIEW USERS
// --------------------------------------------------

app.get(
    "/api/users",
    authenticateUser,
    allowRoles("ADMIN"),
    async (req, res) => {
        try {
            const users = await prisma.user.findMany({
                select: {
                    id: true,
                    name: true,
                    email: true,
                    role: true,
                    createdAt: true,
                },
                orderBy: {
                    id: "asc",
                },
            });

            return res.status(200).json({
                users: users,
            });
        } catch (error) {
            console.error("Error fetching users:", error);

            return res.status(500).json({
                error: "Failed to fetch users.",
            });
        }
    }
);
// --------------------------------------------------
// ADMIN: CHANGE A USER'S ROLE
// --------------------------------------------------

app.patch(
    "/api/users/:id/role",
    authenticateUser,
    allowRoles("ADMIN"),
    async (req, res) => {
        try {
            const userId = Number(req.params.id);
            const { role } = req.body || {};

            if (!Number.isInteger(userId) || userId <= 0) {
                return res.status(400).json({
                    error: "Invalid user ID.",
                });
            }

            const allowedRoles = [ "DEVELOPER", "TESTER"];

            if (!allowedRoles.includes(role)) {
                return res.status(400).json({
                    error: "Invalid role. Use DEVELOPER, or TESTER.",
                });
            }

            // Prevent an Admin from accidentally changing their own role
            if (userId === req.user.id) {
                return res.status(400).json({
                    error: "You cannot change your own role.",
                });
            }

            const result = await prisma.$transaction(async (tx) => {
    // Lock this user while checking and changing their role
    const lockedUsers = await tx.$queryRaw`
        SELECT "id", "role"
        FROM "User"
        WHERE "id" = ${userId}
        FOR UPDATE
    `;

    const existingUser = lockedUsers[0];

    if (!existingUser) {
        return {
            error: "User not found.",
            status: 404,
        };
    }

    if (existingUser.role === "ADMIN") {
        return {
            error: "Admin roles cannot be changed through this route.",
            status: 403,
        };
    }

    if (existingUser.role === "DEVELOPER" && role === "TESTER") {
        const assignedBugCount = await tx.bug.count({
            where: {
                assigneeId: userId,
            },
        });

        if (assignedBugCount > 0) {
            return {
                error:
                    "Reassign this developer's bugs before changing their role to Tester.",
                status: 409,
            };
        }
    }

    const updatedUser = await tx.user.update({
        where: { id: userId },
        data: { role: role },
        select: {
            id: true,
            name: true,
            email: true,
            role: true,
        },
    });

    return { user: updatedUser };
});

if (result.error) {
    return res.status(result.status).json({
        error: result.error,
    });
}

const updatedUser = result.user;

            return res.status(200).json({
                message: "User role updated successfully.",
                user: updatedUser,
            });
        } catch (error) {
            console.error("Error updating user role:", error);

            return res.status(500).json({
                error: "Failed to update user role.",
            });
        }
    }
);
// --------------------------------------------------
// 1. GET ALL BUGS
// --------------------------------------------------

app.get("/api/bugs", async (req, res) => {
    try {
        // Choose which bugs the logged-in user is allowed to see
let bugFilter;

if (req.user.role === "ADMIN") {
    bugFilter = {};
} else if (req.user.role === "DEVELOPER") {
    bugFilter = { assigneeId: req.user.id };
} else if (req.user.role === "TESTER") {
    bugFilter = { reporterId: req.user.id };
} else {
    return res.status(403).json({
        error: "Your role cannot view bugs.",
    });
}

const bugs = await prisma.bug.findMany({
    where: bugFilter,
    orderBy: {
        createdAt: "desc",
    },
});

        res.status(200).json(bugs);
    } catch (error) {
        console.error("Error fetching bugs:", error);

        res.status(500).json({
            error: "Failed to fetch bugs.",
        });
    }
});

// --------------------------------------------------
// CREATE NEW BUG / ISSUE

app.post("/api/bugs", allowRoles("ADMIN", "TESTER"), async (req, res) => {
    try {
        const {
            title,
            description,
            priority,
            severity,
            githubUrl,
        } = req.body;

        // Validate required fields
        if (
            typeof title !== "string" ||
            !title.trim() ||
            typeof description !== "string" ||
            !description.trim()
        ) {
            return res.status(400).json({
                error: "Title and description are required.",
            });
        }

        // Validate priority
        const allowedPriorities = [
            "Low",
            "Medium",
            "High",
            "Critical",
        ];

        if (!allowedPriorities.includes(priority)) {
            return res.status(400).json({
                error: "Invalid priority.",
            });
        }

        // Validate severity
        const allowedSeverities = [
            "Low",
            "Medium",
            "High",
            "Critical",
        ];

        if (!allowedSeverities.includes(severity)) {
            return res.status(400).json({
                error: "Invalid severity.",
            });
        }

        // Validate GitHub repository URL if provided
        if (!validateGithubUrl(githubUrl)) {
            return res.status(400).json({
                error: "Enter a valid HTTPS GitHub repository URL.",
            });
        }

      const bug = await prisma.$transaction(async (tx) => {
    // Create the bug
    const newBug = await tx.bug.create({
        data: {
            title: title.trim(),
            description: description.trim(),
            priority,
            severity,
            githubUrl: githubUrl?.trim() || null,
            reporterId: req.user.id,
        },
    });

    // Record who created it
    await tx.bugActivity.create({
        data: {
            action: "BUG_CREATED",
            details: "Bug was created.",
            bugId: newBug.id,
            userId: req.user.id,
        },
    });

    return newBug;
});

        // Return the newly created issue
        return res.status(201).json(bug);

    } catch (error) {
        console.error("Error creating bug:", error);

        return res.status(500).json({
            error: "Failed to create bug.",
            details: error.message,
        });
    }
});
// --------------------------------------------------
// ASSIGN A BUG TO A DEVELOPER
// --------------------------------------------------

app.patch(
    "/api/bugs/:id/assign",
    allowRoles("ADMIN"),
    async (req, res) => {
        try {
            const bugId = Number(req.params.id);
            const { assigneeId } = req.body || {};

            // Check the bug ID
            if (!Number.isInteger(bugId) || bugId <= 0) {
                return res.status(400).json({
                    error: "Invalid bug ID.",
                });
            }

            // Check the developer ID
            if (!Number.isInteger(assigneeId) || assigneeId <= 0) {
                return res.status(400).json({
                    error: "Please provide a valid developer ID.",
                });
            }

            // Check that the bug exists
            const bug = await prisma.bug.findUnique({
                where: { id: bugId },
            });

            if (!bug) {
                return res.status(404).json({
                    error: "Bug not found.",
                });
            }

            const result = await prisma.$transaction(async (tx) => {
    // Lock the selected user's row while checking their role
    const lockedUsers = await tx.$queryRaw`
        SELECT "id", "name", "role"
        FROM "User"
        WHERE "id" = ${assigneeId}
        FOR UPDATE
    `;

    const developer = lockedUsers[0];

    if (!developer || developer.role !== "DEVELOPER") {
        return {
            error: "The selected user must be a developer.",
            status: 400,
        };
    }

    const assignedBug = await tx.bug.update({
        where: { id: bugId },
        data: { assigneeId: developer.id },
        include: {
            assignee: {
                select: {
                    id: true,
                    name: true,
                    email: true,
                    role: true,
                },
            },
        },
    });

    await tx.bugActivity.create({
        data: {
            action: "BUG_ASSIGNED",
            details: `Bug assigned to ${developer.name} (user ID: ${developer.id}).`,
            bugId: bugId,
            userId: req.user.id,
        },
    });

    return { bug: assignedBug };
});

if (result.error) {
    return res.status(result.status).json({
        error: result.error,
    });
}

const updatedBug = result.bug;

            return res.status(200).json({
                message: "Bug assigned successfully.",
                bug: updatedBug,
            });
        } catch (error) {
            console.error("Bug assignment error:", error);

            return res.status(500).json({
                error: "Failed to assign bug.",
            });
        }
    }
);

// --------------------------------------------------
// 3. UPDATE BUG STATUS
// --------------------------------------------------

app.patch("/api/bugs/:id/status", allowRoles("ADMIN", "DEVELOPER"), async (req, res) => {

    try {
        const id = Number(req.params.id);
        const { status } = req.body;

        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({
                error: "Invalid bug ID.",
            });
        }

        const allowedStatuses = [
            "Open",
            "In Progress",
            "Closed",
        ];

        if (!allowedStatuses.includes(status)) {
            return res.status(400).json({
                error:
                    "Invalid status. Use Open, In Progress, or Closed.",
            });
        }

        const existingBug = await prisma.bug.findUnique({
            where: {
                id: id,
            },
        });

        if (!existingBug) {
            return res.status(404).json({
                error: "Bug not found.",
            });
        }
        // A developer can update only bugs assigned to them
if (
    req.user.role === "DEVELOPER" &&
    existingBug.assigneeId !== req.user.id
) {
    return res.status(403).json({
        error: "You can only update bugs assigned to you.",
    });
}

     const updatedBug = await prisma.$transaction(async (tx) => {
    // Update the bug status
    const bug = await tx.bug.update({
        where: {
            id: id,
        },
        data: {
            status: status,
        },
    });

    // Record the change only if the status is different
    if (existingBug.status !== status) {
        await tx.bugActivity.create({
            data: {
                action: "STATUS_CHANGED",
                details: `Status changed from "${existingBug.status}" to "${status}".`,
                bugId: id,
                userId: req.user.id,
            },
        });
    }

    return bug;
});

        res.status(200).json(updatedBug);
    } catch (error) {
        console.error("Error updating bug status:", error);

        res.status(500).json({
            error: "Failed to update bug status.",
        });
    }
});
// --------------------------------------------------
// ADD AND VIEW BUG COMMENTS
// --------------------------------------------------

// Check whether the current user can access a bug's comments
function canAccessBugComments(user, bug) {
    return (
        user.role === "ADMIN" ||
        (user.role === "DEVELOPER" && bug.assigneeId === user.id) ||
        (user.role === "TESTER" && bug.reporterId === user.id)
    );
}

// Add a comment
app.post("/api/bugs/:id/comments", async (req, res) => {
    try {
        const bugId = Number(req.params.id);
        const { content } = req.body || {};

        if (!Number.isInteger(bugId) || bugId <= 0) {
            return res.status(400).json({
                error: "Invalid bug ID.",
            });
        }

        if (typeof content !== "string" || !content.trim()) {
            return res.status(400).json({
                error: "Comment content is required.",
            });
        }

        const bug = await prisma.bug.findUnique({
            where: { id: bugId },
        });

        if (!bug) {
            return res.status(404).json({
                error: "Bug not found.",
            });
        }

        if (!canAccessBugComments(req.user, bug)) {
            return res.status(403).json({
                error: "You do not have access to comment on this bug.",
            });
        }

       const comment = await prisma.$transaction(async (tx) => {
    const newComment = await tx.comment.create({
        data: {
            content: content.trim(),
            bugId: bugId,
            userId: req.user.id,
        },
        include: {
            user: {
                select: {
                    id: true,
                    name: true,
                },
            },
        },
    });

    await tx.bugActivity.create({
        data: {
            action: "COMMENT_ADDED",
            details: "A comment was added.",
            bugId: bugId,
            userId: req.user.id,
        },
    });

    return newComment;
});

        return res.status(201).json({
            message: "Comment added successfully.",
            comment: comment,
        });
    } catch (error) {
        console.error("Error adding comment:", error);

        return res.status(500).json({
            error: "Failed to add comment.",
        });
    }
});

// View comments
app.get("/api/bugs/:id/comments", async (req, res) => {
    try {
        const bugId = Number(req.params.id);

        if (!Number.isInteger(bugId) || bugId <= 0) {
            return res.status(400).json({
                error: "Invalid bug ID.",
            });
        }

        const bug = await prisma.bug.findUnique({
            where: { id: bugId },
        });

        if (!bug) {
            return res.status(404).json({
                error: "Bug not found.",
            });
        }

        if (!canAccessBugComments(req.user, bug)) {
            return res.status(403).json({
                error: "You do not have access to view comments on this bug.",
            });
        }

        const comments = await prisma.comment.findMany({
            where: { bugId: bugId },
            include: {
                user: {
                    select: {
                        id: true,
                        name: true,
                    },
                },
            },
            orderBy: {
                createdAt: "asc",
            },
        });

        return res.status(200).json({
            comments: comments,
        });
    } catch (error) {
        console.error("Error fetching comments:", error);

        return res.status(500).json({
            error: "Failed to fetch comments.",
        });
    }
});
// --------------------------------------------------
// VIEW BUG ACTIVITY HISTORY
// --------------------------------------------------

app.get("/api/bugs/:id/activities", async (req, res) => {
    try {
        const bugId = Number(req.params.id);

        if (!Number.isInteger(bugId) || bugId <= 0) {
            return res.status(400).json({
                error: "Invalid bug ID.",
            });
        }

        const bug = await prisma.bug.findUnique({
            where: { id: bugId },
        });

        if (!bug) {
            return res.status(404).json({
                error: "Bug not found.",
            });
        }

        // Use the same access rules as bug comments
        if (!canAccessBugComments(req.user, bug)) {
            return res.status(403).json({
                error: "You do not have access to this bug's activity.",
            });
        }

        const activities = await prisma.bugActivity.findMany({
            where: {
                bugId: bugId,
            },
            include: {
                user: {
                    select: {
                        id: true,
                        name: true,
                    },
                },
            },
            orderBy: {
                createdAt: "asc",
            },
        });

        return res.status(200).json({
            activities: activities,
        });
    } catch (error) {
        console.error("Error fetching bug activity:", error);

        return res.status(500).json({
            error: "Failed to fetch bug activity.",
        });
    }
});
// Update bug details
app.put("/api/bugs/:id", allowRoles("ADMIN"), async (req, res) => {

    try {
        const id = Number(req.params.id);

        const {
    title,
    description,
    priority,
    severity,
    githubUrl
} = req.body;

        // Validate issue ID
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({
                error: "Invalid bug ID"
            });
        }

        // Validate required fields
        if (
            typeof title !== "string" ||
            !title.trim() ||
            typeof description !== "string" ||
            !description.trim()
        ) {
            return res.status(400).json({
                error: "Title and description are required"
            });
        }

        // Validate priority
        const allowedPriorities = [
            "Low",
            "Medium",
            "High",
            "Critical"
        ];

        if (!allowedPriorities.includes(priority)) {
            return res.status(400).json({
                error: "Invalid priority"
            });
        }

        // Validate severity
        const allowedSeverities = [
            "Low",
            "Medium",
            "High",
            "Critical"
        ];

        if (!allowedSeverities.includes(severity)) {
            return res.status(400).json({
                error: "Invalid severity"
            });
        }

        // Update the issue in PostgreSQL through Prisma
      const updatedBug = await prisma.$transaction(async (tx) => {
    const bug = await tx.bug.update({
        where: { id },
        data: {
            title: title.trim(),
            description: description.trim(),
            priority,
            severity,
            githubUrl: githubUrl?.trim() || null,
        },
    });

    await tx.bugActivity.create({
        data: {
            action: "BUG_UPDATED",
            details: "Bug details were updated.",
            bugId: id,
            userId: req.user.id,
        },
    });

    return bug;
});

        res.json({
            message: "Bug updated successfully",
            bug: updatedBug
        });

    } catch (error) {
        console.error("Error updating bug:", error);

        if (error.code === "P2025") {
            return res.status(404).json({
                error: "Bug not found"
            });
        }

        res.status(500).json({
            error: "Failed to update bug"
        });
    }
});
// Check for possible duplicate issues
app.post("/api/bugs/check-duplicates", async (req, res) => {
  try {
    const { title, description } = req.body;

    if (!title || !description) {
      return res.status(400).json({
        error: "Title and description are required.",
      });
    }

 // Only compare against bugs this user is allowed to see
let bugFilter;

if (req.user.role === "ADMIN") {
    bugFilter = {};
} else if (req.user.role === "DEVELOPER") {
    bugFilter = { assigneeId: req.user.id };
} else if (req.user.role === "TESTER") {
    bugFilter = { reporterId: req.user.id };
} else {
    return res.status(403).json({
        error: "Your role cannot check for duplicate bugs.",
    });
}

const existingBugs = await prisma.bug.findMany({
    where: bugFilter,
    select: {
        id: true,
        title: true,
        description: true,
        priority: true,
        severity: true,
        status: true,
    },
});

    // Normalize text before comparing it
    function normalizeText(text) {
      return String(text || "")
        .toLowerCase()
        .replace(/[^\w\s]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    }

    // Calculate Jaccard similarity between two texts
    function calculateSimilarity(text1, text2) {
      const words1 = new Set(normalizeText(text1).split(" ").filter(Boolean));
      const words2 = new Set(normalizeText(text2).split(" ").filter(Boolean));

      if (words1.size === 0 || words2.size === 0) {
        return 0;
      }

      const intersection = [...words1].filter((word) =>
        words2.has(word)
      ).length;

      const union = new Set([...words1, ...words2]).size;

      return intersection / union;
    }

    const newIssueText = `${title} ${description}`;

    const duplicates = existingBugs
      .map((bug) => {
        const existingIssueText = `${bug.title} ${bug.description}`;

        const similarity = calculateSimilarity(
          newIssueText,
          existingIssueText
        );

        return {
          ...bug,
          similarity: Math.round(similarity * 100),
        };
      })
      .filter((bug) => bug.similarity >= 35)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 5);

    return res.json({
      duplicates,
      hasDuplicates: duplicates.length > 0,
    });
  } catch (error) {
    console.error("Duplicate detection error:", error);

    return res.status(500).json({
      error: "Unable to check for duplicate issues.",
    });
  }
});

// --------------------------------------------------
// 4. AI-POWERED BUG ANALYSIS
// --------------------------------------------------

app.post("/api/bugs/:id/analyze", async (req, res) => {
    try {
        // Check Gemini configuration
        if (!ai) {
            return res.status(503).json({
                error:
                    "Gemini AI is not configured. Check the GEMINI_API_KEY in your server .env file.",
            });
        }

        // Validate bug ID
        const id = Number(req.params.id);

        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({
                error: "Invalid bug ID.",
            });
        }

        // Find the selected bug
        const bug = await prisma.bug.findUnique({
            where: {
                id: id,
            },
        });

        if (!bug) {
            return res.status(404).json({
                error: "Bug not found.",
            });
        }
        // Check whether the user is allowed to access this bug
if (!canAccessBugComments(req.user, bug)) {
    return res.status(403).json({
        error: "You do not have access to analyze this bug.",
    });
}

        // Prompt sent to Gemini AI
        const prompt = `
You are an experienced software engineer and AI debugging assistant
for DevFlow AI, a bug tracking and developer collaboration platform.

Analyze the following software bug and provide a practical,
developer-friendly response.

BUG DETAILS
-----------
Bug ID: ${bug.id}
Title: ${bug.title}
Description: ${bug.description}
Priority: ${bug.priority}
Severity: ${bug.severity}
Status: ${bug.status}

Provide your response using the following sections.

## 1. Bug Summary

Explain the problem in simple language.
Describe what might be going wrong based on the provided details.

## 2. Possible Root Causes

List the most likely causes of the problem.

Explain why each cause might be relevant.
Clearly state when the information provided is insufficient
to determine the exact cause.

## 3. Debugging Steps

Give clear, numbered steps a developer can follow
to investigate the issue.

Include relevant logs, debugging tools, or checks where appropriate.

## 4. Recommended Fix

Recommend a practical solution based on the available information.

Explain why the solution may resolve the problem.

If the available information is insufficient to identify an exact fix,
explain what additional information is needed.

## 5. Example Code

Provide a relevant code example when possible.

Use Markdown fenced code blocks with the appropriate programming
language, such as javascript, python, java, sql, or php.

Explain:
- What the code does.
- Why it may help.
- Where the developer might need to apply it.

If the programming language, framework, or existing implementation
is unknown, clearly label the code as an illustrative example.

Do not invent existing application files, functions, or source code.
Do not present hypothetical code as if it came from the user's project.

## 6. Testing the Fix

Provide practical test cases to verify the proposed solution.

Include expected results where possible.

Mention relevant edge cases and possible regression tests.

Do not claim that you have executed these tests.

## 7. Severity and Priority Recommendation

Review the current severity and priority.

Recommend changes only when justified by the available information.

Explain your reasoning.

## 8. Additional Information Needed

List any missing information that would help diagnose the issue.

Examples include:
- Error messages and stack traces.
- Relevant source code.
- Steps to reproduce the issue.
- Programming language and framework.
- Operating system and environment details.
- Expected versus actual behavior.

IMPORTANT RULES
---------------
- Be specific, clear, and actionable.
- Do not claim that you executed code or verified a fix.
- Do not guarantee that a suggested solution will work.
- Do not invent error messages, logs, or project details.
- Clearly distinguish confirmed information from assumptions.
- If the bug description is too vague, explain what is missing.
- Use Markdown headings, numbered lists, bullet points,
  and code blocks to make the response easy to read.
`;

        // Generate analysis using Gemini
        const response = await ai.models.generateContent({
            model: "gemini-3.8-flash",
            contents: prompt,
        });

        const analysis = response.text;

        if (!analysis || !analysis.trim()) {
            return res.status(502).json({
                error:
                    "Gemini returned an empty analysis. Please try again.",
            });
        }

        // Send the analysis to the frontend
        res.status(200).json({
            bugId: bug.id,
            bugTitle: bug.title,
            analysis: analysis,
        });
    } catch (error) {
        console.error("AI bug analysis error:", error);

        // Handle common API errors
        const errorMessage =
            error && error.message
                ? error.message
                : "Unknown error";

        if (
            errorMessage.includes("429") ||
            errorMessage.toLowerCase().includes("quota") ||
            errorMessage.toLowerCase().includes("rate limit")
        ) {
            return res.status(429).json({
                error:
                    "Gemini API rate limit or quota reached. Please wait and try again.",
            });
        }

        if (
            errorMessage.includes("503") ||
            errorMessage.toLowerCase().includes("overloaded") ||
            errorMessage.toLowerCase().includes("unavailable")
        ) {
            return res.status(503).json({
                error:
                    "Gemini AI is temporarily unavailable or busy. Please try again shortly.",
            });
        }

        res.status(500).json({
            error:
                "AI analysis failed. Check the server terminal for details.",
        });
    }
});

// --------------------------------------------------
// 5. DELETE A BUG
// --------------------------------------------------

app.delete("/api/bugs/:id", allowRoles("ADMIN"), async (req, res) => {

    try {
        const id = Number(req.params.id);

        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({
                error: "Invalid bug ID.",
            });
        }

        const existingBug = await prisma.bug.findUnique({
            where: {
                id: id,
            },
        });

        if (!existingBug) {
            return res.status(404).json({
                error: "Bug not found.",
            });
        }

        await prisma.bug.delete({
            where: {
                id: id,
            },
        });

        res.status(200).json({
            message: "Bug deleted successfully.",
            id: id,
        });
    } catch (error) {
        console.error("Error deleting bug:", error);

        res.status(500).json({
            error: "Failed to delete bug.",
        });
    }
});
// Smart Bug Priority Recommendation
app.post("/api/bugs/recommend-priority", async (req, res) => {
    try {
        const { title, description } = req.body;

        if (!title || !description) {
            return res.status(400).json({
                error: "Title and description are required."
            });
        }

        const text = `${title} ${description}`.toLowerCase();

        let priority = "Medium";
        let reason = "The issue may affect functionality but needs further investigation.";

        const criticalKeywords = [
            "data loss",
            "security breach",
            "payment failure",
            "all users",
            "complete outage",
            "system down",
            "database down"
        ];

        const highKeywords = [
            "crash",
            "cannot login",
            "can't login",
            "unable to login",
            "login failure",
            "not working",
            "unavailable",
            "blocked",
            "failure",
            "fails",
            "error"
        ];

        const lowKeywords = [
            "typo",
            "spelling",
            "font",
            "color",
            "alignment",
            "cosmetic",
            "minor ui"
        ];

        if (criticalKeywords.some(keyword => text.includes(keyword))) {
            priority = "High";
            reason = "The issue may affect data security, payments, or overall system availability.";
        } else if (highKeywords.some(keyword => text.includes(keyword))) {
            priority = "High";
            reason = "The issue may prevent users from completing an important operation.";
        } else if (lowKeywords.some(keyword => text.includes(keyword))) {
            priority = "Low";
            reason = "The issue appears cosmetic and may not prevent core functionality.";
        }

        res.json({
            priority,
            reason,
            method: "Rule-based recommendation"
        });

    } catch (error) {
        console.error("Priority recommendation error:", error);

        res.status(500).json({
            error: "Unable to recommend bug priority."
        });
    }
});
// AI-Powered Bug Severity Recommendation
app.post("/api/bugs/recommend-severity", async (req, res) => {
  try {
    const { title, description } = req.body;

    if (!title || !description) {
      return res.status(400).json({
        error: "Title and description are required."
      });
    }

    const text = `${title} ${description}`.toLowerCase();

    let severity = "Medium";
    let reason =
      "The issue affects functionality and needs further investigation.";

    const criticalKeywords = [
      "complete outage",
      "system down",
      "application down",
      "database down",
      "data loss",
      "security breach",
      "all users affected"
    ];

    const highKeywords = [
      "crash",
      "cannot login",
      "can't login",
      "unable to login",
      "payment failure",
      "application freezes",
      "feature unavailable",
      "login failure"
    ];

    const lowKeywords = [
      "typo",
      "spelling",
      "font",
      "color",
      "alignment",
      "cosmetic",
      "minor ui"
    ];

    if (criticalKeywords.some(keyword => text.includes(keyword))) {
      severity = "Critical";
      reason =
        "The issue may cause a major outage, data loss, or a serious security problem.";
    } else if (highKeywords.some(keyword => text.includes(keyword))) {
      severity = "High";
      reason =
        "The issue may prevent users from completing an important operation.";
    } else if (lowKeywords.some(keyword => text.includes(keyword))) {
      severity = "Low";
      reason =
        "The issue appears cosmetic and may not affect core functionality.";
    }

    res.json({
      severity,
      reason,
      method: "Rule-based recommendation"
    });

  } catch (error) {
    console.error("Severity recommendation error:", error);

    res.status(500).json({
      error: "Unable to recommend bug severity."
    });
  }
});
// --------------------------------------------------
// 7. CREATE GITHUB ISSUE
// --------------------------------------------------

app.post("/api/github/create-issue", allowRoles("ADMIN"), async (req, res) => {
    try {
        const { githubUrl, title, description, priority, severity } = req.body;

        // Validate required fields
        if (
            typeof githubUrl !== "string" ||
            typeof title !== "string" ||
            !title.trim() ||
            typeof description !== "string" ||
            !description.trim()
        ) {
            return res.status(400).json({
                error: "GitHub URL, title, and description are required."
            });
        }

        // Validate the repository URL
        let parsedUrl;

        try {
            parsedUrl = new URL(githubUrl);
        } catch {
            return res.status(400).json({
                error: "Enter a valid GitHub repository URL."
            });
        }

        if (
            parsedUrl.protocol !== "https:" ||
            parsedUrl.hostname !== "github.com"
        ) {
            return res.status(400).json({
                error: "Only HTTPS GitHub URLs are allowed."
            });
        }

        const parts = parsedUrl.pathname.split("/").filter(Boolean);

        if (
            parts.length !== 2 ||
            parts.some(part => !/^[a-zA-Z0-9_.-]+$/.test(part))
        ) {
            return res.status(400).json({
                error: "Use a URL like https://github.com/owner/repository."
            });
        }

        const [owner, repo] = parts;
        const token = process.env.GITHUB_TOKEN;

        if (!token) {
            return res.status(500).json({
                error: "GitHub token is not configured on the server."
            });
        }

        // Prepare the GitHub issue description
        const issueBody = [
            description.trim(),
            "",
            "---",
            `Priority: ${priority || "Not specified"}`,
            `Severity: ${severity || "Not specified"}`,
            "",
            "Created using DevFlow AI."
        ].join("\n");

        // Send the request to GitHub
        const githubResponse = await fetch(
            `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`,
            {
                method: "POST",
                headers: {
                    "Accept": "application/vnd.github+json",
                    "Authorization": `Bearer ${token}`,
                    "X-GitHub-Api-Version": "2022-11-28",
                    "Content-Type": "application/json",
                    "User-Agent": "DevFlow-AI"
                },
                body: JSON.stringify({
                    title: title.trim(),
                    body: issueBody
                })
            }
        );

        const result = await githubResponse.json();

        if (!githubResponse.ok) {
            console.error(
                "GitHub API error:",
                githubResponse.status,
                result.message
            );

            return res.status(400).json({
                error: result.message || "GitHub could not create the issue."
            });
        }

        return res.status(201).json({
            message: "GitHub Issue created successfully!",
            issueNumber: result.number,
            issueUrl: result.html_url,
            title: result.title
        });

    } catch (error) {
        console.error("Error creating GitHub Issue:", error);

        return res.status(500).json({
            error: "Failed to create GitHub Issue."
        });
    }
});
// --------------------------------------------------
// 6. START SERVER
// --------------------------------------------------

const server = app.listen(PORT, () => {
    console.log("----------------------------------");
    console.log("DevFlow AI Backend Started");
    console.log(`Server running at http://localhost:${PORT}`);
    console.log(
        `Gemini AI: ${ai ? "Configured" : "Not configured"}`
    );
    console.log("----------------------------------");
});

// Handle unexpected server errors
server.on("error", (error) => {
    console.error("Server error:", error);
});

// Gracefully close database connections
async function shutdown() {
    console.log("Shutting down DevFlow AI server...");

    server.close(async () => {
        try {
            await prisma.$disconnect();
            console.log("Database connection closed.");
            process.exit(0);
        } catch (error) {
            console.error(
                "Error closing database connection:",
                error
            );
            process.exit(1);
        }
    });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
