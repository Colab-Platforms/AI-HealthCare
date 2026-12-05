const jwt = require('jsonwebtoken');
const User = require('../models/User');
const HealthReport = require('../models/HealthReport');
const Doctor = require('../models/Doctor');
const DietPlanTemplate = require('../models/DietPlanTemplate');
const DeficiencyRule = require('../models/DeficiencyRule');
const SupplementMapping = require('../models/SupplementMapping');
const QuickFoodCheck = require('../models/QuickFoodCheck');
const Appointment = require('../models/Appointment');
const WearableData = require('../models/WearableData');
const ChatHistory = require('../models/ChatHistory');
const PersonalizedDietPlan = require('../models/PersonalizedDietPlan');
const Otp = require('../models/Otp');
const cache = require('../utils/cache');
const { logActivity } = require('../utils/activityLogger');
const { withProfiles, profileOf, userIdsMatching } = require('../modules/health-profile/services/profileReadService'); // health facts from HealthProfile (only source)

// User Management
exports.getAllUsers = async (req, res) => {
  try {
    const { 
      role, 
      status, 
      search, 
      page = 1, 
      limit = 20, 
      startDate, 
      endDate,
      ageMin,
      ageMax,
      gender,
      isDiabetic,
      dietaryPreference,
      isActive
    } = req.query;
    
    const filter = {};
    
    if (role) {
      if (role === 'user') {
        filter.role = { $in: ['user', 'patient'] };
      } else {
        filter.role = role;
      }
    }
    
    if (status === 'active') filter.isActive = true;
    if (status === 'inactive') filter.isActive = false;

    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
        { phone: { $regex: String(search).replace(/[^\d+]/g, '') || '^$', $options: 'i' } }
      ];
    }

    // Add date filter
    if (startDate || endDate) {
      filter.createdAt = {};
      if (startDate) {
        filter.createdAt.$gte = new Date(startDate);
      }
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        filter.createdAt.$lte = end;
      }
    }

    // Health-fact filters: matched in HealthProfile (the only source of health facts).
    const healthIds = await userIdsMatching({
      ageMin, ageMax,
      gender: gender && gender !== 'all' ? gender : undefined,
      isDiabetic: isDiabetic && isDiabetic !== 'all' ? isDiabetic : undefined,
      dietaryPreference: dietaryPreference && dietaryPreference !== 'all' ? dietaryPreference : undefined,
    });
    if (healthIds) filter._id = { $in: healthIds };

    if (isActive !== undefined && isActive !== 'all') {
      filter.isActive = isActive === 'true';
    }

    const users = await User.find(filter)
      .select('-password')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(parseInt(limit))
      .lean();

    const total = await User.countDocuments(filter);
    res.json({ users, total, page: parseInt(page), pages: Math.ceil(total / limit) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.getUserDetails = async (req, res) => {
  try {
    const user = await User.findById(req.params.id).select('-password');
    if (!user) return res.status(404).json({ message: 'User not found' });

    // Fetch diverse activity types
    const [reports, appointments] = await Promise.all([
      HealthReport.find({ user: req.params.id }).sort({ createdAt: -1 }).limit(10).lean(),
      Appointment.find({ patient: req.params.id }).sort({ date: -1 }).limit(10).lean()
    ]);

    // Simple activity consolidation
    const activity = [
      ...reports.map(r => ({ type: 'report', title: 'Report Processed', date: r.createdAt, status: r.status })),
      ...appointments.map(a => ({ type: 'appointment', title: 'Appointment Linked', date: a.date, status: a.status }))
    ].sort((a, b) => b.date - a.date).slice(0, 15);

    // nutritionGoal: built from HealthGoal (the stored field was removed 26 Nov).
    const nutritionGoal = await require('../services/healthGoalService').getNutritionGoal(user._id);
    res.json({ user: { ...user.toObject(), profile: await profileOf(user), nutritionGoal }, activity, reportCount: reports.length });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.updateUserStatus = async (req, res) => {
  try {
    const { isActive } = req.body;
    const user = await User.findByIdAndUpdate(
      req.params.id,
      { isActive },
      { new: true }
    ).select('-password');
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json(user);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.updateUserRole = async (req, res) => {
  try {
    const { role } = req.body;
    if (!['user', 'admin', 'takeadmin', 'superadmin', 'patient', 'client', 'doctor'].includes(role)) {
      return res.status(400).json({ message: 'Invalid role' });
    }

    const user = await User.findByIdAndUpdate(
      req.params.id,
      { role },
      { new: true }
    ).select('-password');

    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json(user);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.impersonateUser = async (req, res) => {
  try {
    const user = await User.findById(req.params.id).select('-password');
    if (!user) return res.status(404).json({ message: 'User not found' });

    // A compromised admin must not be able to mint a long-lived token for
    // another privileged account — cap impersonation to non-admin targets.
    if (user.role === 'admin' || user.role === 'superadmin') {
      return res.status(403).json({ message: 'Cannot impersonate admin users' });
    }

    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '30m' });

    await logActivity(req.user._id, 'ADMIN_IMPERSONATE_USER', 'authentication', {
      targetUserId: user._id,
      targetEmail: user.email,
    }, req);

    res.json({
      _id: user._id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      profile: await profileOf(user), // health facts from HealthProfile
      nutritionGoal: await require('../services/healthGoalService').getNutritionGoal(user._id), // from HealthGoal (field removed 26 Nov)
      foodPreferences: user.foodPreferences,
      subscription: user.subscription,
      healthMetrics: user.healthMetrics,
      token
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.deleteUser = async (req, res) => {
  try {
    const { id } = req.params;
    const user = await User.findById(id);

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Protection for critical roles
    if (user.role === 'admin' || user.role === 'superadmin') {
      return res.status(403).json({ message: 'Cannot delete admin users via this dashboard' });
    }

    // Cascading deletion
    await Promise.all([
      User.findByIdAndDelete(id),
      HealthReport.deleteMany({ user: id }),
      WearableData.deleteMany({ user: id }),
      Doctor.findOneAndDelete({ user: id }),
      ChatHistory.deleteMany({ userId: id }), // ChatHistory's field is `userId` (was `user`: matched nothing)
      Appointment.deleteMany({ patient: id }),
      Otp.deleteMany({ email: user?.email }),
      require('../modules/health-profile/models/HealthProfile').deleteMany({ user: id }),
      require('../modules/health-profile/models/ProfileHistory').deleteMany({ user: id }),
      require('../modules/ai-coach/models/CoachState').deleteMany({ user: id }),
      require('../modules/ai-coach/models/SymptomLog').deleteMany({ user: id }),
    ]);

    res.json({ message: 'User and all related data deleted successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};


// Report Oversight
exports.getAllReports = async (req, res) => {
  try {
    const { status, page = 1, limit = 20, userId } = req.query;
    const filter = {};
    if (status) filter.status = status;
    if (userId) {
      // userId is already the user ID from frontend
      filter.user = userId;
    }

    const reports = await HealthReport.find(filter)
      .populate('user', 'name email')
      .select('reportType status createdAt aiAnalysis.healthScore')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(parseInt(limit));

    const total = await HealthReport.countDocuments(filter);
    res.json({ reports, total, page: parseInt(page), pages: Math.ceil(total / limit) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Get unique users who have reports (for autocomplete)
exports.getUniqueReportUsers = async (req, res) => {
  try {
    // Get all unique users who have reports
    const users = await HealthReport.aggregate([
      {
        $group: {
          _id: '$user'
        }
      },
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'userData'
        }
      },
      {
        $unwind: '$userData'
      },
      {
        $project: {
          _id: '$userData._id',
          name: '$userData.name',
          email: '$userData.email'
        }
      },
      {
        $sort: { name: 1 }
      }
    ]);

    res.json({ success: true, users });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.getReportStats = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const cacheKey = `admin-stats:${startDate || ''}:${endDate || ''}`;

    const payload = await cache.getOrSet(cacheKey, async () => {
      // Build date filter
      const dateFilter = {};
      if (startDate || endDate) {
        dateFilter.createdAt = {};
        if (startDate) {
          dateFilter.createdAt.$gte = new Date(startDate);
        }
        if (endDate) {
          const end = new Date(endDate);
          end.setHours(23, 59, 59, 999);
          dateFilter.createdAt.$lte = end;
        }
      }

      // Growth Data - Use provided date range or last 7 days
      let startDateForGrowth;
      if (startDate) {
        startDateForGrowth = new Date(startDate);
      } else {
        startDateForGrowth = new Date();
        startDateForGrowth.setDate(startDateForGrowth.getDate() - 7);
      }
      const growthDateFilter = { $gte: startDateForGrowth, ...(endDate ? { $lte: new Date(endDate) } : {}) };

      // All independent DB round-trips run in parallel instead of sequentially —
      // was 11 awaited-one-after-another queries, the main cause of /admin being slow.
      const [
        totalReports, completedReports, failedReports,
        totalUsers, activeUsers, AllUsers, repeatUsers,
        recentReports, reportGrowth, userGrowth, distribution
      ] = await Promise.all([
        HealthReport.countDocuments(dateFilter),
        HealthReport.countDocuments({ ...dateFilter, status: 'completed' }),
        HealthReport.countDocuments({ ...dateFilter, status: 'failed' }),
        User.countDocuments({ role: { $in: ['patient', 'user'] }, ...dateFilter }),
        User.countDocuments({ role: { $in: ['patient', 'user'] }, isActive: true, ...dateFilter }),
        User.countDocuments({ role: 'user', ...dateFilter }),
        User.countDocuments({ role: 'user', loginCount: { $gt: 1 }, ...dateFilter }),
        HealthReport.find(dateFilter).populate('user', 'name').sort({ createdAt: -1 }).limit(10),
        HealthReport.aggregate([
          { $match: { createdAt: growthDateFilter } },
          { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
          { $sort: { _id: 1 } }
        ]),
        User.aggregate([
          { $match: { createdAt: growthDateFilter, role: { $in: ['patient', 'user'] } } },
          { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
          { $sort: { _id: 1 } }
        ]),
        HealthReport.aggregate([
          { $match: dateFilter },
          { $group: { _id: { $ifNull: ["$reportType", "General"] }, value: { $sum: 1 } } },
          { $project: { name: "$_id", value: 1, _id: 0 } }
        ]),
      ]);

      return {
        stats: {
          totalReports, completedReports, failedReports,
          totalUsers, activeUsers,
          reportGrowth,
          userGrowth,
          distribution,
          uniqueUsers: AllUsers,
          repeatUsers
        },
        recentReports
      };
    }, 120); // 2 min cache — this data doesn't need to be real-time on every dashboard load

    res.json(payload);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Deficiency Management
exports.getDeficiencyRules = async (req, res) => {
  try {
    const rules = await DeficiencyRule.find().sort({ name: 1 });
    res.json(rules);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.createDeficiencyRule = async (req, res) => {
  try {
    const rule = await DeficiencyRule.create(req.body);
    res.status(201).json(rule);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.updateDeficiencyRule = async (req, res) => {
  try {
    const rule = await DeficiencyRule.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!rule) return res.status(404).json({ message: 'Rule not found' });
    res.json(rule);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.deleteDeficiencyRule = async (req, res) => {
  try {
    await DeficiencyRule.findByIdAndDelete(req.params.id);
    res.json({ message: 'Rule deleted' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Supplement Management
exports.getSupplementMappings = async (req, res) => {
  try {
    const mappings = await SupplementMapping.find().sort({ deficiency: 1 });
    res.json(mappings);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.createSupplementMapping = async (req, res) => {
  try {
    const mapping = await SupplementMapping.create(req.body);
    res.status(201).json(mapping);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.updateSupplementMapping = async (req, res) => {
  try {
    const mapping = await SupplementMapping.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!mapping) return res.status(404).json({ message: 'Mapping not found' });
    res.json(mapping);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.deleteSupplementMapping = async (req, res) => {
  try {
    await SupplementMapping.findByIdAndDelete(req.params.id);
    res.json({ message: 'Mapping deleted' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Diet Plan Management
exports.getDietPlanTemplates = async (req, res) => {
  try {
    const { status } = req.query;
    const filter = {};
    if (status) filter.status = status;
    const templates = await DietPlanTemplate.find(filter).sort({ createdAt: -1 });
    res.json(templates);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.createDietPlanTemplate = async (req, res) => {
  try {
    const template = await DietPlanTemplate.create({ ...req.body, createdBy: req.user._id });
    res.status(201).json(template);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.updateDietPlanTemplate = async (req, res) => {
  try {
    const template = await DietPlanTemplate.findByIdAndUpdate(
      req.params.id,
      { ...req.body, updatedBy: req.user._id },
      { new: true }
    );
    if (!template) return res.status(404).json({ message: 'Template not found' });
    res.json(template);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.approveDietPlanTemplate = async (req, res) => {
  try {
    const { status } = req.body; // 'approved' or 'rejected'
    const template = await DietPlanTemplate.findByIdAndUpdate(
      req.params.id,
      { status, approvedBy: req.user._id, approvedAt: new Date() },
      { new: true }
    );
    if (!template) return res.status(404).json({ message: 'Template not found' });
    res.json(template);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.deleteDietPlanTemplate = async (req, res) => {
  try {
    await DietPlanTemplate.findByIdAndDelete(req.params.id);
    res.json({ message: 'Template deleted' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Doctor Management
exports.getAllDoctors = async (req, res) => {
  try {
    const { status, page = 1, limit = 20 } = req.query;
    const filter = {};
    if (status) filter.approvalStatus = status;

    const doctors = await Doctor.find(filter)
      .populate('user', 'name email isActive')
      .populate('approvedBy', 'name')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(parseInt(limit));

    const total = await Doctor.countDocuments(filter);
    const pending = await Doctor.countDocuments({ approvalStatus: 'pending' });

    res.json({ doctors, total, pending, page: parseInt(page), pages: Math.ceil(total / limit) });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.approveDoctor = async (req, res) => {
  try {
    const { id } = req.params;
    const doctor = await Doctor.findById(id);

    if (!doctor) {
      return res.status(404).json({ message: 'Doctor not found' });
    }

    doctor.approvalStatus = 'approved';
    doctor.approvedBy = req.user._id;
    doctor.approvedAt = new Date();
    doctor.isListed = true;
    await doctor.save();

    res.json({ message: 'Doctor approved successfully', doctor });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.rejectDoctor = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    const doctor = await Doctor.findById(id);
    if (!doctor) {
      return res.status(404).json({ message: 'Doctor not found' });
    }

    doctor.approvalStatus = 'rejected';
    doctor.rejectionReason = reason || 'Application rejected by admin';
    doctor.isListed = false;
    await doctor.save();

    res.json({ message: 'Doctor rejected', doctor });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.createDoctor = async (req, res) => {
  try {
    const doctor = await Doctor.create(req.body);
    res.status(201).json(doctor);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.updateDoctor = async (req, res) => {
  try {
    const doctor = await Doctor.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!doctor) return res.status(404).json({ message: 'Doctor not found' });
    res.json(doctor);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.deleteDoctor = async (req, res) => {
  try {
    await Doctor.findByIdAndDelete(req.params.id);
    res.json({ message: 'Doctor removed' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.toggleDoctorVisibility = async (req, res) => {
  try {
    const doctor = await Doctor.findById(req.params.id);
    if (!doctor) return res.status(404).json({ message: 'Doctor not found' });
    doctor.isAvailable = !doctor.isAvailable;
    await doctor.save();
    res.json(doctor);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Food Cache Management
exports.getAllCachedFoods = async (req, res) => {
  try {
    const { search, page = 1, limit = 20 } = req.query;
    const filter = {};
    if (search) {
      filter.$or = [
        { foodName: { $regex: search, $options: 'i' } },
        { searchDescription: { $regex: search, $options: 'i' } }
      ];
    }

    const foods = await QuickFoodCheck.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(parseInt(limit));

    const [total, allFoods, withMicronutrients] = await Promise.all([
      QuickFoodCheck.countDocuments(filter),
      QuickFoodCheck.estimatedDocumentCount(),
      QuickFoodCheck.countDocuments({ 'micronutrients.0': { $exists: true } }),
    ]);
    // Completeness % = foods with micronutrients filled in ÷ all foods × 100
    const completeness = {
      allFoods,
      withMicronutrients,
      pct: allFoods > 0 ? Math.round((withMicronutrients / allFoods) * 100) : 0,
    };
    res.json({ foods, total, page: parseInt(page), pages: Math.ceil(total / limit), completeness });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.createCachedFood = async (req, res) => {
  try {
    const data = req.body;
    if (data.healthScore && !data.healthScore10) data.healthScore10 = data.healthScore / 10;
    if (!data.scanType) data.scanType = 'text';

    const food = await QuickFoodCheck.create({
      ...data,
      userId: req.user._id, // Mark as created/modified by admin
      timestamp: new Date()
    });
    res.status(201).json(food);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.bulkCreateCachedFood = async (req, res) => {
  try {
    const foods = req.body.foods;
    if (!Array.isArray(foods)) {
      return res.status(400).json({ message: 'Payload must contain a "foods" array' });
    }

    const processedFoods = foods.map(data => {
      let healthScore10 = data.healthScore10;
      if (data.healthScore && !healthScore10) healthScore10 = data.healthScore / 10;

      return {
        ...data,
        healthScore10,
        scanType: data.scanType || 'text',
        userId: req.user._id,
        timestamp: new Date()
      };
    });

    const result = await QuickFoodCheck.insertMany(processedFoods);
    res.status(201).json({ message: `${result.length} food items added to global intelligence`, count: result.length });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.updateCachedFood = async (req, res) => {
  try {
    const data = req.body;
    if (data.healthScore && !data.healthScore10) data.healthScore10 = data.healthScore / 10;

    const food = await QuickFoodCheck.findByIdAndUpdate(
      req.params.id,
      { ...data, userId: req.user._id }, // Updated by admin
      { new: true }
    );
    if (!food) return res.status(404).json({ message: 'Food item not found' });
    res.json(food);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.deleteCachedFood = async (req, res) => {
  try {
    await QuickFoodCheck.findByIdAndDelete(req.params.id);
    res.json({ message: 'Food item removed from cache' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.clearAllCachedFoods = async (req, res) => {
  try {
    const result = await QuickFoodCheck.deleteMany({});
    res.json({ message: 'Global food database cleared successfully', count: result.deletedCount });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};


// Advanced user filtering with multiple criteria
exports.getFilteredUsers = async (req, res) => {
  try {
    const {
      ageMin,
      ageMax,
      gender,
      activityLevel,
      isDiabetic,
      role,
      isActive,
      dietaryPreference,
      search,
      startDate,
      endDate,
      page = 1,
      limit = 20,
      sortBy = 'createdAt',
      sortOrder = -1
    } = req.query;

    // Build filter object
    const filter = {};

    // Health-fact filters: matched in HealthProfile (the only source of health facts).
    const healthIds = await userIdsMatching({
      ageMin, ageMax,
      gender: gender && gender !== 'all' ? gender : undefined,
      activityLevel: activityLevel && activityLevel !== 'all' ? activityLevel : undefined,
      isDiabetic: isDiabetic && isDiabetic !== 'all' ? isDiabetic : undefined,
      dietaryPreference: dietaryPreference && dietaryPreference !== 'all' ? dietaryPreference : undefined,
    });
    if (healthIds) filter._id = { $in: healthIds };

    // Role filter
    if (role && role !== 'all') {
      filter.role = role;
    }

    // Active status filter
    if (isActive !== undefined && isActive !== 'all') {
      filter.isActive = isActive === 'true';
    }

    // Dietary preference: part of the HealthProfile filter above.

    // Search filter (name or email)
    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } }
      ];
    }

    // Date range filter
    if (startDate || endDate) {
      filter.createdAt = {};
      if (startDate) {
        filter.createdAt.$gte = new Date(startDate);
      }
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        filter.createdAt.$lte = end;
      }
    }

    // Calculate pagination
    const skip = (parseInt(page) - 1) * parseInt(limit);

    // Execute query
    const users = await User.find(filter)
      .select('name email profile.age profile.gender profile.activityLevel profile.isDiabetic role isActive createdAt')
      .sort({ [sortBy]: parseInt(sortOrder) })
      .skip(skip)
      .limit(parseInt(limit))
      .lean().then(withProfiles);

    // Get total count for pagination
    const total = await User.countDocuments(filter);

    res.json({
      success: true,
      data: users,
      pagination: {
        total,
        page: parseInt(page),
        limit: parseInt(limit),
        pages: Math.ceil(total / parseInt(limit))
      },
      appliedFilters: {
        ageMin: ageMin ? parseInt(ageMin) : null,
        ageMax: ageMax ? parseInt(ageMax) : null,
        gender: gender || null,
        activityLevel: activityLevel || null,
        isDiabetic: isDiabetic || null,
        role: role || null,
        isActive: isActive || null,
        dietaryPreference: dietaryPreference || null,
        search: search || null,
        startDate: startDate || null,
        endDate: endDate || null
      }
    });
  } catch (error) {
    console.error('Get filtered users error:', error);
    res.status(500).json({ success: false, message: 'Failed to get filtered users', error: error.message });
  }
};
